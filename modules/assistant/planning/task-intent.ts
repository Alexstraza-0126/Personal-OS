/** Recognize requested operations, separately from dates, task facts and Planner state. */
export function taskOperations(input: string) {
  const text = input.normalize('NFKC').trim();
  if (/只是想聊|只想聊|先聊聊|先别排.*聊/.test(text))
    return { capture: false, plan: false, query: false, reviseDeadline: false, complete: false, homeworkQuery: false };
  const clauses = text.split(/[，,。；;！？!?\n]/).map(part => part.trim()).filter(Boolean);
  // Quoted examples and questions about how to operate the app grant no write intent.
  const discussion = /^(?:什么是|解释|介绍|讲解|聊聊)|例如|比如|举个例子|示例|(?:怎么|如何|是否|要不要|该不该).*(?:记录|登记|添加|创建|记入)|[“「"'].*(?:记在|记一下|登记|添加|完成|做完|截止|到期).*?[”」"']/.test(text);
  const positive = clauses.filter(part => !/(?:不要|不用|不想|无需|别|先不|取消).*(?:记|登记|添加|创建|新建|安排|排期|排程)/.test(part));
  const capture = !discussion && positive.some(part => /(?:帮我|给我|请|麻烦)?(?:记一下|记下来|登记|记录到|记在|记到|记入)|(?:新增|新建|创建|添加).*(?:任务|待办)|(?:加入|加到|放进).*(?:任务|待办)/.test(part));
  const plan = !discussion && positive.some(part => /安排|排期|排程/.test(part));
  const uncertain = /[?？]|怎么|如何|是否|要不要|该不该|(?:了吗|了没|了么|没有|吗|么|吧)[。！!\s]*$|如果|假如|假设|可能|也许|应该|等.+再/.test(text);
  const negatedChange = /(?:不要|不用|不想|无需|先别|别|先不|不再|还没|没有|尚未|未曾)|(?:没|未)(?:做完|完成|写完|搞定)|未(?:将|把).*?(?:截止|到期)|未(?:修改|改|延后|推迟|延期|提前)/.test(text);
  const reviseDeadline = !discussion && !capture && !plan && !uncertain && !negatedChange
    && /(?:截止|到期).*(?:改成|改到|改为|修改|更新|延后|推迟|延期|提前|延长)|(?:修改|更新|延后|推迟|延期|提前).*(?:截止|到期)/.test(text);
  const complete = !discussion && !capture && !plan && !reviseDeadline && !uncertain && !negatedChange
    && /作业|任务|待办|报告|这份|这项|这个|它/.test(text)
    && /(?:已经|已|刚刚|刚)(?:做完|完成|写完|搞定)|(?:做完|完成|写完|搞定)(?:了|啦)|(?:标记|设为|改为).*(?:已完成|完成)/.test(text)
    && !/明天|后天|准备|打算|计划|希望|争取|将要|还要|就要/.test(text);
  const homeworkQuery = !discussion && !capture && !plan && !reviseDeadline && !complete
    && /作业|homework|assignments?/i.test(text)
    && /哪些|有什么|有哪些|列出|列一下|看看|查看|查询|(?:最近|近期).*作业.*(?:情况|清单)/.test(text);
  const query = !capture && !plan && !reviseDeadline && !complete && (homeworkQuery
    || /(?:什么时候|哪天|何时).*(?:交|截止|到期)|(?:作业|任务|待办).*(?:截止日期|截止时间|状态|完成了吗|做完了吗)|(?:查询|查看).*(?:任务|待办)/.test(text));
  return { capture, plan, query, reviseDeadline, complete, homeworkQuery };
}

export function refersToCurrentTask(input: string) {
  return /^(?:再)?(?:帮我|请)?安排(?:一下)?(?:什么时候做|什么时候完成|一下|它|这个任务|这项任务)?[。！!\s]*$/.test(input.trim())
    || /(?:刚才|刚刚)(?:登记|记录|添加|讨论)的|(?:安排|排期).*(?:这项任务|这个任务|这份作业|这个作业|这项作业|它)/.test(input);
}
