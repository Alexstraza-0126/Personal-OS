const http = require('node:http');
const actions = ['验收任务一', '验收任务二'].map((title, index) => ({ type: 'upsert', title, date: '2026-09-07', startTime: `${14 + index}:00`, endTime: `${14 + index}:30` }));
http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  req.resume();
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ choices: [{ message: { content: actions.map((action) => `[[QISHI_ACTION:${JSON.stringify(action)}]]`).join('\n') } }] }));
}).listen(4189, '127.0.0.1');
