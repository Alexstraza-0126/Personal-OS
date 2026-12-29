import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { checkedPreset, decodeBackup, decodePresets, periodKey, type PeriodPreset } from '../import/period-presets';

function snapshot() {
  try {
    const raw = window.localStorage.getItem(periodKey);
    return { raw, items: decodePresets(raw), error: '' };
  } catch {
    return { raw: null, items: [], error: '本地模板不可用，仍可手动填写节次。' };
  }
}

export function PeriodPresets({ periodMap, confirmed, disabled, apply }: {
  periodMap: string; confirmed: boolean; disabled: boolean; apply: (value: string) => void;
}) {
  const [saved, setSaved] = useState(snapshot);
  const [selected, setSelected] = useState(saved.items[0]?.name ?? '');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const current = saved.items.find(item => item.name === selected);

  function commit(items: PeriodPreset[], next: string) {
    if (saved.error) return;
    try {
      if (window.localStorage.getItem(periodKey) !== saved.raw) {
        setSaved(snapshot());
        setMessage('模板列表已变化，请重新选择并核对。');
        return;
      }
      const raw = JSON.stringify(items);
      window.localStorage.setItem(periodKey, raw);
      setSaved({ raw, items, error: '' });
      setSelected(next);
      setMessage('已更新本地节次模板。');
    } catch { setMessage('模板保存失败，请检查本地存储空间。'); }
  }

  function save() {
    try {
      const template = checkedPreset({ name, periodMap });
      if (saved.items.some(item => item.name === template.name)) throw new Error('名称已使用，请换一个模板名称。');
      commit([...saved.items, template], template.name);
    } catch (error) { setMessage(error instanceof Error ? error.message : '节次模板无效'); }
  }

  function download(template: PeriodPreset) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, template })], { type: 'application/json' }));
    link.download = '节次模板.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  async function restore(file: File) {
    try {
      if (file.size > 20000) throw new Error('节次模板文件过大');
      const template = decodeBackup(await file.text());
      if (!window.confirm(`将模板“${template.name}”载入当前表单？\n${template.periodMap}`)) return;
      setName(template.name);
      apply(template.periodMap);
      setMessage('已载入备份。请重新核对后保存模板。');
    } catch { setMessage('无法读取节次模板，请检查文件格式与版本。'); }
  }

  return <fieldset disabled={disabled} className="import-settings period-presets">
    <legend>本机节次模板</legend>
    <label>节次模板名称<Input maxLength={60} value={name} onChange={event => setName(event.target.value)} /></label>
    <Button variant="outline" disabled={!confirmed || !name.trim() || !!saved.error} onClick={save}>保存节次模板</Button>
    <label>已保存模板<select value={selected} onChange={event => setSelected(event.target.value)}>
      <option value="">选择模板预览</option>
      {saved.items.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
    </select></label>
    {current && <pre>{current.periodMap}</pre>}
    <Button variant="outline" disabled={!current} onClick={() => {
      if (current) { apply(current.periodMap); setMessage('节次已应用，请重新核对学期与节次。'); }
    }}>应用所选模板</Button>
    <Button variant="outline" disabled={!current} onClick={() => {
      if (current && window.confirm(`删除模板“${current.name}”？已有课程与当前表单会保留。`)) {
        commit(saved.items.filter(item => item.name !== current.name), '');
      }
    }}>删除所选模板</Button>
    <Button variant="outline" disabled={!current} onClick={() => current && download(current)}>导出所选模板</Button>
    <label>载入模板备份<input type="file" accept=".json" onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) void restore(file);
    }} /></label>
    <output>{saved.error || message}</output>
  </fieldset>;
}
