import { useCallback, useState } from 'react';
import type { ToolsModel } from './contracts';
import { checkedDrawOptions, pickRandomItem } from './service';

export function usePickerSession(model: ToolsModel) {
  const [selection, setSelection] = useState('lunch');
  const [result, setResult] = useState('');
  const activeId = (model.values.picker.find(item => item.id === selection) ?? model.values.picker[0])?.id;
  const send = model.send;
  const select = useCallback((id: string) => { setSelection(id); setResult(''); }, []);
  const drawFromOptions = useCallback(async (raw: unknown) => {
    const options = checkedDrawOptions(raw);
    const result = pickRandomItem(options);
    if (activeId) await send({ type: 'setDrawOptions', id: activeId, options });
    setResult(result);
    return result;
  }, [activeId, send]);
  return { activeId, result, select, setResult, drawFromOptions };
}
