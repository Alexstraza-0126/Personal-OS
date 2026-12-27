import { useState } from 'react';

export function useScanExclusions() {
  const [text, setText] = useState('');
  const paths = [...new Set(text.split(/\r?\n/).map(value => value.trim()).filter(Boolean))];
  const preview = paths.join('、');
  return {
    paths,
    confirmScan: () => !paths.length || window.confirm(
      '本次扫描跳过以下相对目录及其子目录：' + preview +
      '。旧索引中的这些位置将移除，原件不变。确认继续？'),
    editor: <details>
      <summary>本次扫描排除目录（{paths.length}）</summary>
      <label>每行填写一个相对子目录，如 课程/build
        <textarea value={text} onChange={event => setText(event.target.value)} />
      </label>
      <p>排除预览：{preview || '无'}。下次进入页面需重新指定，清空后重扫可恢复索引。</p>
    </details>,
  };
}
