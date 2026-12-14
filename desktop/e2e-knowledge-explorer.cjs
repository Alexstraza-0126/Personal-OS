const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {_electron:electron}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {electronExecutable}=require('./dev-runtime.cjs');
const {pdfFixture}=require('./knowledge-parser-fixtures.cjs');

async function verify(){
  const real=false,output=path.resolve(__dirname,real?'../work/knowledge-explorer-real-e2e':'../work/knowledge-explorer-e2e'); fs.mkdirSync(output,{recursive:true});
  const root=fs.mkdtempSync(path.join(output,'fixture-')),data=path.join(root,'user-data');fs.mkdirSync(data);
  const source=path.join(root,'大学课程资料'),name='示例章节乙.pdf';
  const relative=real?name:path.join('星光场与磁性材料','课件',name);
  if(!real){fs.mkdirSync(path.dirname(path.join(source,relative)),{recursive:true});fs.writeFileSync(path.join(source,relative),pdfFixture(['Introduction','Homework','1. Magnetic domain structure','2. Calculate energy','Answers']));
    for(const [filename,body] of [['课堂笔记.md','# 课堂笔记\n磁畴结构'],['old.ppt','unsupported presentation'],['old.doc','unsupported document'],['bad.pdf','broken']])fs.writeFileSync(path.join(source,'星光场与磁性材料',filename),body);
    const others=path.join(source,'星光场与磁性材料','其他');fs.mkdirSync(others);for(let index=0;index<31;index++)fs.writeFileSync(path.join(others,`extra-${index}.bin`),`unique-${index}`);
    fs.mkdirSync(path.join(source,'空文件夹'));
  }
  const snapshot=directory=>fs.readdirSync(directory,{withFileTypes:true}).flatMap(entry=>{const target=path.join(directory,entry.name);return entry.isSymbolicLink()?[]:entry.isDirectory()?snapshot(target):[{path:target,hash:createHash('sha256').update(fs.readFileSync(target)).digest('hex'),mtime:fs.statSync(target).mtimeMs}];});
  const before=snapshot(source),bootstrap=path.join(root,'bootstrap.cjs');
  fs.writeFileSync(path.join(data,'qishi-state.json'),JSON.stringify({
    tasks:[{id:'explorer-sentinel',title:'已有任务保持原样',source:'验收',note:'资料库操作不应改动此任务',status:'inbox',createdAt:new Date().toISOString()}],
    events:[{id:'explorer-sentinel-event',title:'已有日程保持原样',date:'2020-01-02',startTime:'09:00',endTime:'10:00'}],
    courses:[{id:'magnetism',name:'星光场与磁性物理',teacher:'',day:1,row:1,span:1,time:'08:30–10:05',activeWeeks:[1],location:'',weeks:'1周',tone:'blue'}]}));
  fs.writeFileSync(bootstrap,`const {app,BrowserWindow,dialog,net,shell}=require('electron');app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__explorerNetwork=0;net.fetch=async()=>{global.__explorerNetwork++;throw new Error('Network forbidden');};global.__explorerOpened=[];
    const actualOpen=shell.openPath.bind(shell);shell.openPath=async target=>{const result=${real&&process.env.KNOWLEDGE_E2E_REAL_OPEN==='1'?'await actualOpen(target)':"''"};global.__explorerOpened.push({path:target,result});return result;};
    BrowserWindow.prototype.show=function(){};const loadFile=BrowserWindow.prototype.loadFile;BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return loadFile.apply(this,args);};
    global.__explorerDialogs=0;dialog.showOpenDialog=async()=>++global.__explorerDialogs===1?{canceled:true,filePaths:[]}:{canceled:false,filePaths:[${JSON.stringify(source)}]};require(${JSON.stringify(path.join(__dirname,'main.cjs'))});`);
  let app,page;const errors=[];
  const launch=async()=>{const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.QISHI_DESKTOP_DEV_URL;delete env.QISHI_DEV_RESTART_SESSION;
    app=await electron.launch({executablePath:electronExecutable(),args:[bootstrap],env,timeout:30000});page=await app.firstWindow();page.setDefaultTimeout(real?180000:60000);page.on('pageerror',error=>errors.push(error.message));
    await page.addLocatorHandler(page.getByRole('button',{name:'稍后再写',exact:true}),async button=>button.click());
    await page.waitForFunction(()=>Boolean(window.qishiDesktop?.knowledge?.browseExplorer));await page.getByRole('button',{name:'资料库',exact:true}).first().click();
    await page.getByRole('region',{name:'智能文件资源管理器',exact:true}).waitFor();
  };
  const api=async(method,...args)=>page.evaluate(({method,args})=>window.qishiDesktop.knowledge[method](...args),{method,args});
  const businessSnapshot=()=>page.evaluate(async()=>{const state=await window.qishiDesktop.loadState();return {tasks:state.tasks,events:state.events,courses:state.courses,calendarRevision:state.calendarRevision};});
  const layoutChecks=[];
  const checkLayout=async(width,height)=>{
    await page.setViewportSize({width,height});
    const geometry=await page.locator('.knowledge-explorer').evaluate(explorer=>{
      const rect=node=>{const box=node.getBoundingClientRect();return {top:box.top,bottom:box.bottom,left:box.left,right:box.right};};
      return {overflow:explorer.scrollWidth>explorer.clientWidth+1,sidebar:rect(explorer.querySelector('.knowledge-explorer-sidebar')),main:rect(explorer.querySelector('.knowledge-explorer-main')),
        layout:rect(explorer.querySelector('.knowledge-explorer-layout')),details:explorer.querySelector('.knowledge-explorer-details')?rect(explorer.querySelector('.knowledge-explorer-details')):null,
        rows:[...explorer.querySelectorAll('tbody tr')].map(row=>({box:rect(row),contents:[...row.querySelectorAll('button,small,.knowledge-assignment-badge')].map(rect).filter(box=>box.bottom>box.top)}))};
    });
    assert.equal(geometry.overflow,false);assert(geometry.sidebar.right<=geometry.main.left+1||geometry.sidebar.bottom<=geometry.main.top+1);
    if(geometry.details)assert(geometry.layout.bottom<=geometry.details.top+1);
    assert(geometry.rows.length>0);for(let index=0;index<geometry.rows.length;index++){const row=geometry.rows[index];assert(row.contents.every(box=>box.top>=row.box.top-1&&box.bottom<=row.box.bottom+1));if(index)assert(geometry.rows[index-1].box.bottom<=row.box.top+1);}
    layoutChecks.push({width,height,rows:geometry.rows.length,noOverlap:true});
  };
  try{
    await launch();const businessBefore=await businessSnapshot();assert.equal(businessBefore.tasks.length,1);assert.equal(businessBefore.events.length,1);
    assert.equal(await api('addFolder'),null);assert.deepEqual(await api('listFolders'),[]);
    await page.getByRole('button',{name:'添加资料文件夹',exact:true}).click();await page.locator('.knowledge-notice').filter({hasText:'扫描完成'}).waitFor();
    assert(await page.getByRole('complementary',{name:'文件夹树'}).getByRole('button').count()>0);
    const initialFolder=(await api('listFolders'))[0],initialDirectories=await api('listExplorerDirectories',initialFolder.id),rootNode=initialDirectories.find(node=>node.parentKey===''),child=initialDirectories.find(node=>node.parentKey===rootNode.key&&!node.missing);
    assert(child);await page.locator('.knowledge-explorer-table').getByRole('button',{name:child.name,exact:true}).click();await page.getByRole('button',{name:'返回上级目录',exact:true}).click();
    await page.getByLabel('搜索文件',{exact:true}).fill(name);const row=()=>page.locator('.knowledge-explorer-table tbody tr').filter({hasText:name});
    await row().locator('[data-location-status="candidate"]').filter({hasText:'作业'}).waitFor();
    assert.match(await row().textContent(),/课件/);assert.match(await row().textContent(),/星光场与磁性物理/);
    await page.locator('.knowledge-explorer-sidebar').getByRole('button',{name:/^星光场与磁性物理 \(/}).click();
    const sourceEntry=(await api('browseExplorer',{folderId:initialFolder.id,query:name})).entries[0];
    await page.locator('.knowledge-explorer-sidebar').getByRole('button').filter({hasText:`来源：${sourceEntry.source.name} (`}).click();
    await page.locator('.knowledge-explorer-sidebar').getByRole('button',{name:/^作业 \(/}).click();await row().locator('[data-location-status="candidate"]').filter({hasText:'作业'}).waitFor();
    await row().getByRole('button',{name,exact:true}).click();await page.locator('.knowledge-notice').filter({hasText:'系统默认程序'}).waitFor();
    await row().getByRole('button',{name:'详情 / 作业',exact:true}).click();const detail=()=>page.getByRole('region',{name:'文件详情',exact:true});
    await detail().getByRole('button',{name:'查看作业',exact:true}).waitFor();
    const file=await api('getExplorerFile',(await api('listFolders'))[0].id,(await api('browseExplorer',{folderId:(await api('listFolders'))[0].id,query:name})).entries[0].key);
    const section=file.assignmentSections.find(section=>section.sectionType==='assignment');assert(section);if(real)assert.equal(section.pageStart,62);
    const sectionRow=detail().locator(`[data-section-id="${section.id}"]`);await sectionRow.getByRole('button',{name:'确认',exact:true}).click();
    await sectionRow.getByRole('button',{name:'查看作业',exact:true}).click();await page.locator('.knowledge-notice').filter({hasText:'已打开原文件'}).waitFor();
    const opened=await app.evaluate(()=>global.__explorerOpened);assert.equal(opened.length,2);assert(opened.every(item=>item.path===path.join(source,relative)&&item.result===''));
    const folder=(await api('listFolders'))[0],dirs=await api('listExplorerDirectories',folder.id);assert(dirs.length>1);
    await page.getByLabel('文件排序',{exact:true}).selectOption('modifiedAt');await page.getByRole('button',{name:'升序',exact:true}).click();
    await page.locator('.knowledge-local-search > summary').click();const search=page.getByRole('region',{name:'本地正文检索',exact:true});
    await search.getByLabel('正文关键词',{exact:true}).fill(real?'磁畴':'Magnetic');await search.getByRole('button',{name:'搜索正文',exact:true}).click();
    await search.locator('.knowledge-search-count').filter({hasText:/找到 [1-9]\d* 个命中页/}).waitFor();
    await page.waitForFunction(async folderId=>!(await window.qishiDesktop.knowledge.browseExplorer({folderId})).recognition.running,folder.id);
    const initialExplorer=await api('browseExplorer',{folderId:folder.id}),summaryBefore=initialExplorer.summary;assert.deepEqual(await businessSnapshot(),businessBefore);
    if(!real){
      await page.getByRole('button',{name:'返回文件夹浏览',exact:true}).click();
      await page.getByLabel('搜索文件',{exact:true}).fill('extra-');await page.getByText('共 31 项 · 第 1 页',{exact:true}).waitFor();await checkLayout(1440,1000);await checkLayout(1060,900);await page.getByRole('button',{name:'下一页',exact:true}).first().click();await page.getByText('共 31 项 · 第 2 页',{exact:true}).waitFor();
      const moved=path.join(source,'星光场与磁性材料','课件','renamed.pdf');fs.renameSync(file.path,moved);await api('scanFolder',folder.id,{recognize:true});
      await page.getByLabel('搜索文件',{exact:true}).fill('renamed.pdf');const movedRow=()=>page.locator('.knowledge-explorer-table tbody tr').filter({hasText:'renamed.pdf'});await page.getByRole('button',{name:'刷新',exact:true}).click();await movedRow().getByRole('button',{name:'详情 / 作业',exact:true}).click();
      assert.equal((await api('getAssignmentSections',`document_${file.hash}`)).find(item=>item.id===section.id).status,'confirmed');assert.equal((await api('resolveCitation',await api('createAssignmentCitation',section.id))).file.path,moved);
      const note=path.join(source,'星光场与磁性材料','课堂笔记.md');const prior=(await api('listFiles',{limit:500})).files.find(item=>item.path===note).hash;fs.writeFileSync(note,'# Updated note\nHomework\n1. Local exercise');await api('scanFolder',folder.id,{recognize:true});
      await page.getByLabel('搜索文件',{exact:true}).fill('课堂笔记');await page.getByRole('button',{name:'刷新',exact:true}).click();await page.locator('.knowledge-explorer-table tbody tr').filter({hasText:'课堂笔记'}).getByText('已就绪',{exact:true}).waitFor();
      assert.notEqual((await api('listFiles',{limit:500})).files.find(item=>item.path===note).hash,prior);
      fs.unlinkSync(note);await api('scanFolder',folder.id,{recognize:true});await page.getByRole('button',{name:'刷新',exact:true}).click();await page.locator('.knowledge-explorer-table tbody tr').filter({hasText:'课堂笔记'}).getByText('文件已不存在',{exact:true}).waitFor();
      await page.getByLabel('搜索文件',{exact:true}).fill('renamed.pdf');
    }
    await checkLayout(1440,1000);await checkLayout(1060,900);await page.setViewportSize({width:1440,height:1000});await page.locator('.knowledge-explorer > header').evaluate(node=>node.scrollIntoView({block:'start'}));await page.waitForTimeout(500);
    assert.equal(await page.locator('.knowledge-explorer').evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);
    const image=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG().toString('base64'));
    fs.writeFileSync(path.join(output,'explorer-1440.png'),Buffer.from(image,'base64'));await page.setViewportSize({width:1060,height:900});assert.equal(await page.locator('.knowledge-explorer').evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);
    assert.equal(await app.evaluate(()=>global.__explorerNetwork),0);assert.deepEqual(errors,[]);await app.close();app=null;await launch();
    const entries=await api('browseExplorer',{folderId:folder.id,query:real?name:'renamed.pdf'});assert.equal(entries.entries[0].hash,file.hash);await page.getByRole('button',{name:'刷新',exact:true}).click();assert.equal(await app.evaluate(()=>global.__explorerNetwork),0);
    const beforeRemove=snapshot(source);await page.locator('.knowledge-explorer-root-settings > summary').click();await page.getByRole('button',{name:'删除索引',exact:true}).click();
    await page.getByText('添加已有文件夹即可开始。',{exact:true}).waitFor();assert.deepEqual(await api('listFolders'),[]);assert.deepEqual(snapshot(source),beforeRemove);
    assert.deepEqual(await businessSnapshot(),businessBefore);
    await app.close();app=null;if(real)assert.deepEqual(snapshot(source),before);
    const filenames=directory=>fs.readdirSync(directory,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?filenames(path.join(directory,entry.name)):[entry.name]);assert(!filenames(data).some(name=>/\.(pdf|docx?|pptx?|txt|md|jpg|rar)$/i.test(name)));
    fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({real,originalFile:path.join(source,relative),initialSummary:summaryBefore,sourceGroups:initialExplorer.groups,assignment:{pageStart:section.pageStart,pageEnd:section.pageEnd},directories:dirs.length,opened,networkRequests:0,realOsOpen:real&&process.env.KNOWLEDGE_E2E_REAL_OPEN==='1',noCopies:true,originalsUnchanged:real,cacheImported:false,layouts:[1440,1060],layoutChecks,chooserCancelNoIndex:true,removeIndexPreservesOriginals:true,businessDataUnchanged:{tasks:businessBefore.tasks.length,events:businessBefore.events.length,courses:businessBefore.courses.length,calendarRevision:businessBefore.calendarRevision}},null,2));
    console.log(`PASS: Electron ${real?'real course folder':'local fixtures'}; folder tree, all formats, local classification/course/assignment, ordinary/source open, search/Citation, sort/paging, cache/restart, zero network/copies${real?'':', move/edit/missing'}`);
  }catch(error){fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({message:error.message,errors,html:await page?.content().catch(()=> '')},null,2));throw error;}
  finally{if(app)await app.close();assert.equal(path.dirname(path.resolve(root)),output);assert(path.basename(root).startsWith('fixture-'));fs.rmSync(root,{recursive:true,force:true});}
}
verify().catch(error=>{console.error(error);process.exitCode=1;});
