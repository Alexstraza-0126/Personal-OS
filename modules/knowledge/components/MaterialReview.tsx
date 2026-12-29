'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import type { MaterialCheck, MaterialReviewPort } from '../contracts/managed';

const labels: Record<MaterialCheck['kind'], string> = {
  staged: '中断暂存', registered: '已登记', unknown: '未登记', missing: '登记路径缺失', skipped: '已跳过链接或特殊文件',
};

function SourceCheck({ id, title, resolve }: {
  id: string;
  title: string;
  resolve: NonNullable<MaterialReviewPort['resolve']>;
}) {
  const [result, setResult] = useState('');
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    setResult('');
    try {
      const source = await resolve(id);
      setResult(source.valid ? '来源有效' : '来源失效 · ' + (source.reason || '请核对外部文件夹及文件版本'));
    } catch {
      setResult('暂时无法核对，请稍后重试');
    } finally {
      setChecking(false);
    }
  }

  return <li className="py-1">
    <span className="mr-2">{title}</span>
    <Button size="sm" variant="outline" disabled={checking} onClick={check}>
      {checking ? '正在核对…' : '核对来源'}
    </Button>
    <output className="block">{result}</output>
  </li>;
}

export function MaterialReview({ port }: { port: MaterialReviewPort }) {
  const [rows, setRows] = useState<MaterialCheck[] | null>(null);
  const [error, setError] = useState(false);
  const attempt = useRef(0);

  async function inspect() {
    const request = ++attempt.current;
    setRows(null);
    setError(false);
    try {
      const result = await port.inspect();
      if (attempt.current === request) setRows(result);
    } catch {
      if (attempt.current === request) setError(true);
    }
  }

  const findings = rows?.filter(row => row.kind !== 'registered' || row.group);
  return <Dialog onOpenChange={open => {
    port.onOpenChange?.(open);
    if (open) void inspect();
    else attempt.current++;
  }}>
    <DialogTrigger render={<Button variant="outline" />}>只读核对</DialogTrigger>
    <DialogContent className="max-h-[85vh] overflow-y-auto break-all sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>核对托管副本和外部原件</DialogTitle>
        <DialogDescription>
          仅读取当前托管目录。不会同步、删除、打开原件或修改任务。请先备份，再按相对路径核对。
        </DialogDescription>
      </DialogHeader>
      <section>
        <h3 className="font-medium">托管目录和登记记录</h3>
        {error && <p role="alert">无法完整检查，请确认目录在线、可读且未发生变更。</p>}
        {!error && !rows && <output className="block">正在检查暂存并比较文件内容…</output>}
        {findings && <>
          <output className="block">{findings.length ? '待核对条目 ' + findings.length : '未发现待核对条目'}</output>
          {findings.length > 0 && <p>同组文件内容相同，可能共用存储。暂存文件可能不完整，请保留原件并与备份比对。</p>}
          <ul className="max-h-52 overflow-auto">
            {findings.map((row, index) => <li key={index} className="border-b py-1">
              <strong>{labels[row.kind]}</strong>
              {row.group && <span> · 同内容组 {row.group}</span>}
              {row.bytes !== undefined && <span> · {row.bytes} 字节</span>}
              <p>{row.path}</p>
            </li>)}
          </ul>
        </>}
        {(rows || error) && <Button size="sm" variant="outline" onClick={inspect}>重新核对</Button>}
      </section>
      <section>
        <h3 className="font-medium">外部原件与作业任务</h3>
        <p>若来源失效，请检查索引目录连接和版本，保留已创建的任务。</p>
        {!port.sources.length ? <p>暂无带来源的任务</p> : !port.resolve ? <p>当前环境不支持来源核对</p> :
          <ul>{port.sources.map(task => <SourceCheck key={task.id} {...task} resolve={port.resolve!} />)}</ul>}
      </section>
    </DialogContent>
  </Dialog>;
}
