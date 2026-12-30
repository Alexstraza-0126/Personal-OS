'use client';

import { Fragment } from 'react';
import { Archive, FileText, FolderOpen, FolderPlus, Plus, RotateCcw, Search, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MaterialReview } from './MaterialReview';
import type { CourseMaterial, MaterialCollection, MaterialReviewPort } from '../contracts/managed';
import { matchesMaterialName, materialKind, type MaterialSort } from '../material-browser';

export type ManagedLibraryProps = {
  review?: MaterialReviewPort;
  materialsPath: string;
  movingMaterials: boolean;
  changeMaterialsPath: () => unknown;
  materialSearch: string;
  setMaterialSearch: (value: string) => void;
  sortedMaterialCollections: readonly MaterialCollection[];
  filteredMaterialCourses: readonly MaterialCollection[];
  activeMaterialCourse: MaterialCollection | undefined;
  setActiveMaterialCourseKey: (value: string) => void;
  courseMaterials: readonly CourseMaterial[];
  activeCourseMaterials: readonly CourseMaterial[];
  refreshMaterials: () => unknown;
  newCollectionName: string;
  setNewCollectionName: (value: string) => void;
  addMaterialCollection: () => unknown;
  materialDragOver: boolean;
  setMaterialDragOver: (value: boolean) => void;
  materialImportBusy: boolean;
  dropMaterials: (files: File[]) => unknown;
  materialImportResult: string;
  materialFolders: readonly { courseId: string; path: string }[];
  setMaterialFolder: (folder: string) => void;
  folderKey: string;
  currentFolder: string;
  materialSort: MaterialSort;
  setMaterialSort: (value: MaterialSort) => void;
  materialGrouped: boolean;
  setMaterialGrouped: (value: boolean) => void;
  focusInput: () => void;
  onQuickCourse: () => void;
  onNewFolder: () => void;
  openFolder: (id: string) => unknown;
  courseCatalog: readonly { key: string; name: string }[];
  associateCourse: (id: string, key: string) => void;
  moveMaterial: (path: string, folder: string) => unknown;
  deleteMaterialCollection: (item: MaterialCollection) => unknown;
  openCourseMaterial: (item: CourseMaterial) => unknown;
  removeCourseMaterial: (item: CourseMaterial) => unknown;
  addCourseMaterials: (item: MaterialCollection) => unknown;
};

export function ManagedLibrary(props: ManagedLibraryProps) {
  const { materialsPath, movingMaterials, changeMaterialsPath, materialSearch, setMaterialSearch, sortedMaterialCollections, filteredMaterialCourses, activeMaterialCourse, setActiveMaterialCourseKey, courseMaterials, activeCourseMaterials, refreshMaterials, newCollectionName, setNewCollectionName, addMaterialCollection, materialDragOver, setMaterialDragOver, materialImportBusy, dropMaterials, materialImportResult, materialFolders, setMaterialFolder, folderKey, currentFolder, materialSort, setMaterialSort, materialGrouped, setMaterialGrouped, focusInput, onQuickCourse, onNewFolder, openFolder, courseCatalog, associateCourse, moveMaterial, deleteMaterialCollection, openCourseMaterial, removeCourseMaterial, addCourseMaterials } = props;
  return (<div className="materials-view">
                <section className="materials-rail">
                  {props.review && <MaterialReview port={props.review} />}
                  <details className="material-storage"><summary>存储设置</summary><small>资料存储位置</small><p title={materialsPath}>{materialsPath || '桌面应用本地目录'}</p><Button variant="outline" disabled={movingMaterials} onClick={() => void changeMaterialsPath()}>{movingMaterials ? '正在复制资料…' : '更换存储文件夹'}</Button><small>选择空文件夹，复制现有资料并保留原件。</small></details>
<div className="materials-search"><Search /><input className="library-text-input" onPointerDown={focusInput} autoComplete="off" aria-label="搜索资料分类或文件" value={materialSearch} onChange={(event) => setMaterialSearch(event.target.value)} placeholder="搜索分类或文件名" /></div>
<div className="materials-course-list">{sortedMaterialCollections.map((collection) => { const count = courseMaterials.filter((material) => material.courseId === collection.id && (matchesMaterialName(collection.name, materialSearch) || matchesMaterialName(material.name, materialSearch))).length; return <button key={collection.id} className={activeMaterialCourse?.id === collection.id ? 'active' : ''} onClick={() => setActiveMaterialCourseKey(collection.id)}><i className={collection.tone}><Archive /></i><span><strong>{collection.name}</strong><small>{collection.note}</small></span><b>{count}</b></button>; })}{!filteredMaterialCourses.length && <div className="materials-no-course"><Archive /><span>{materialSearch.trim() ? '没有匹配的分类或文件' : '尚无资料分类'}</span></div>}</div>
<Button variant="outline" onClick={() => void refreshMaterials()}><RotateCcw />同步文件夹</Button><div className="materials-new"><input className="library-text-input" onPointerDown={focusInput} aria-label="新分类名称" autoComplete="off" value={newCollectionName} onChange={(event) => setNewCollectionName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); addMaterialCollection(); } }} placeholder="新分类，例如：竞赛资料" /><button aria-label="快速添加课程资料库" onClick={onQuickCourse}><Plus /></button></div>
                </section>
                <section className={`materials-browser ${materialDragOver ? 'file-drag-over' : ''}`} onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = materialImportBusy || !activeMaterialCourse ? 'none' : 'copy'; setMaterialDragOver(true); } }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setMaterialDragOver(false); }} onDrop={(event) => { event.preventDefault(); event.stopPropagation(); void dropMaterials(Array.from(event.dataTransfer.files)); }}>
                  {activeMaterialCourse && <div className="library-folders grid-cols-1">
                    <div>
                      <Button variant="ghost" onClick={() => setMaterialFolder(folderKey)}>根目录</Button>
                      {currentFolder && <>
                        <span className="min-w-0 max-w-full truncate" title={currentFolder}> / {currentFolder}</span>
                        <Button variant="ghost" onClick={() => setMaterialFolder(folderKey + currentFolder.split('/').slice(0, -1).join('/'))}>上一级</Button>
                      </>}
                    </div>
                    <div>
                      {materialFolders.filter(folder => folder.courseId === activeMaterialCourse.id
                        && folder.path.split('/').slice(0, -1).join('/') === currentFolder).map(folder => (
                        <Button variant="outline" key={folder.path} className="min-w-0 max-w-full" title={folder.path}
                          onClick={() => setMaterialFolder(folderKey + folder.path)}>
                          <FolderOpen /><span className="truncate">{folder.path.split('/').pop()}</span>
                        </Button>
                      ))}
                    </div>
                  </div>}
<output className="material-drop-hint compact-drop-hint"><Upload size={20} /><span>{materialImportBusy ? '正在复制资料，请稍候…' : activeMaterialCourse ? '拖入文件即可添加' : '先选择或创建分类，再拖入文件'}</span></output>{materialImportResult && <output className="material-import-result">{materialImportResult}</output>}
                  <details className="material-browser-tools"><summary>排序与显示</summary><label>排序<select aria-label="资料排序" value={materialSort} onChange={(event) => setMaterialSort(event.target.value as MaterialSort)}><option value="name">名称（自然顺序）</option><option value="newest">最新添加优先</option><option value="oldest">最早添加优先</option><option value="size">文件大小（从大到小）</option></select></label><label className="material-group-toggle"><input type="checkbox" checked={materialGrouped} onChange={(event) => setMaterialGrouped(event.target.checked)} />按文件类型自动分类</label>{materialSearch.trim() && <Button variant="outline" onClick={() => setMaterialSearch('')}>清空搜索</Button>}</details>
{activeMaterialCourse ? <><header><div><span className={`course-library-icon ${activeMaterialCourse.tone}`}><Archive /></span><p><h2>{activeMaterialCourse.name}</h2><details className="library-course-setting"><summary>关联课程</summary><select aria-label="资料库关联课程" value={activeMaterialCourse.courseKey || (courseCatalog.some(course => course.key === activeMaterialCourse.id) ? activeMaterialCourse.id : '')} onChange={event => associateCourse(activeMaterialCourse.id, event.target.value)}><option value="">独立分类（不关联课程）</option>{courseCatalog.map(course => <option key={course.key} value={course.key}>{course.name}</option>)}</select></details><em>{materialSearch.trim() ? '含全部子目录' : activeMaterialCourse.note} · {activeCourseMaterials.length} 份资料</em></p></div><div><Button variant="outline" onClick={() => void openFolder(activeMaterialCourse.id)}><FolderOpen />文件夹</Button><Button variant="outline" onClick={() => void deleteMaterialCollection(activeMaterialCourse)}><Trash2 />删除分类</Button><Button onClick={onNewFolder}><FolderPlus />新建文件夹</Button></div></header><div className="materials-file-list">{activeCourseMaterials.length ? activeCourseMaterials.map((material, index) => <Fragment key={material.id}>{materialGrouped && (index === 0 || materialKind(activeCourseMaterials[index - 1]) !== materialKind(material)) && <h3 className="material-type-heading">{materialKind(material)}<small>{activeCourseMaterials.filter((file) => materialKind(file) === materialKind(material)).length} 份</small></h3>}<div><span className="file-kind"><FileText /></span><button className="file-main" onClick={() => void openCourseMaterial(material)}><strong>{material.name}</strong>{materialSearch.trim() && <small style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={material.folder || '根目录'}>所在目录 · {material.folder || '根目录'}</small>}<small>{material.extension.toUpperCase() || '文件'} · {material.size < 1024 * 1024 ? `${Math.max(1, Math.round(material.size / 1024))} KB` : `${(material.size / 1024 / 1024).toFixed(1)} MB`} · {new Date(material.addedAt).toLocaleDateString('zh-CN')}</small></button><Button size="sm" variant="outline" onClick={() => void openCourseMaterial(material)}><FolderOpen />打开</Button><details className="file-options"><summary>更多</summary><small>移动到</small><select className="file-move-select" aria-label={`移动${material.name}到文件夹`} value={material.folder || ''} onChange={event => void moveMaterial(material.storedPath, event.target.value)}><option value="">根目录</option>{materialFolders.filter((folder) => folder.courseId === material.courseId).map((folder) => <option key={folder.path} value={folder.path}>{folder.path}</option>)}</select><button className="file-remove" aria-label={`移除${material.name}`} onClick={() => void removeCourseMaterial(material)}><Trash2 /></button></details></div></Fragment>) : <div className="materials-empty"><span><Archive /></span><h3>这个分类还是空的</h3><p>是否创建分类、保存哪些资料完全由你决定，不再跟课表课程绑定。</p><Button onClick={() => void addCourseMaterials(activeMaterialCourse)}><FolderPlus />添加第一份资料</Button></div>}</div></> : <div className="materials-empty"><span><Archive /></span><h3>{materialSearch.trim() ? '没有找到匹配名称' : '自由建立资料分类'}</h3><p>{materialSearch.trim() ? '试试更短的关键词，或清空搜索查看全部资料。' : '左侧输入名称即可新建；没有资料的课程无需出现在这里。'}</p></div>}
                </section>
              </div>);
}
