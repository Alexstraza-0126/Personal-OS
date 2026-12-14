'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { KnowledgeDesktopApi } from '../contracts/knowledge-types';
import type {
  ExplorerFile,
  ExplorerResult,
} from '../contracts/explorer/explorer-types';
import {
  DOCUMENT_CATEGORIES,
  DOCUMENT_CATEGORY_LABELS,
  type DocumentCategory,
  type KnowledgeCourse,
  type ProfileOverrideChange,
} from '../contracts/analysis/analysis-types';

export function KnowledgeReviewEditor({
  entry,
  api,
  courses,
  onSaved,
  onClose,
}: {
  entry: ExplorerFile;
  api: KnowledgeDesktopApi;
  courses: KnowledgeCourse[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const [category, setCategory] = useState(
      entry.category === 'unknown' ||
        (entry.category === 'other' && entry.categorySource !== 'user')
        ? ''
        : entry.category,
    ),
    [course, setCourse] = useState(entry.course.courseName ?? ''),
    [unlinked, setUnlinked] = useState(
      entry.course.source === 'user' && !entry.course.courseName,
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const id = useId(),
    ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <section
      ref={ref}
      className="knowledge-review-editor"
      aria-label={`核对 ${entry.name}`}
    >
      <h3>核对资料 · {entry.name}</h3>
      <p className="knowledge-path">
        来源：{entry.source.path}
        <br />
        文件：{entry.path}
      </p>
      <p>
        当前类别：{DOCUMENT_CATEGORY_LABELS[entry.category]}（
        {entry.categorySource === 'user'
          ? '人工确认'
          : entry.categorySource === 'ai'
            ? '已有分析'
            : '本地规则'}
        ） · 当前课程：{entry.course.courseName ?? '待确认'}
      </p>
      {entry.confidence !== null && (
        <p>已有分类置信度：{Math.round(entry.confidence * 100)}%</p>
      )}
      <ul>
        {entry.reviewReasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          setError('');
          void api
            .setProfileOverride(entry.hash!, {
              category: (category as DocumentCategory) || null,
              courseName: unlinked ? '' : course.trim() || null,
            })
            .then(onSaved)
            .catch(() =>
              setError('保存未确认成功，请刷新后核对；本次输入已保留。'),
            )
            .finally(() => setBusy(false));
        }}
      >
        <label>
          资料类别
          <select
            aria-label="核对资料类别"
            value={category}
            disabled={busy}
            onChange={(event) =>
              setCategory(event.target.value as DocumentCategory)
            }
          >
            <option value="">保持类别待确认</option>
            {DOCUMENT_CATEGORIES.filter((item) => item !== 'unknown').map(
              (item) => (
                <option key={item} value={item}>
                  {DOCUMENT_CATEGORY_LABELS[item]}
                </option>
              ),
            )}
          </select>
        </label>
        <label>
          关联课程
          <input
            aria-label="核对关联课程"
            list={`${id}-courses`}
            value={course}
            maxLength={160}
            disabled={busy || unlinked}
            placeholder="留空则继续待确认"
            onChange={(event) => setCourse(event.target.value)}
          />
        </label>
        <datalist id={`${id}-courses`}>
          {courses.map((course) => (
            <option key={course.id} value={course.name}>
              {course.name}
            </option>
          ))}
        </datalist>
        <label className="knowledge-review-check">
          <input
            type="checkbox"
            checked={unlinked}
            disabled={busy}
            onChange={(event) => setUnlinked(event.target.checked)}
          />
          明确不关联课程
        </label>
        <p className="knowledge-help">
          仅保存你确认的类别与课程；未确定的字段继续待确认。不调用
          AI，不修改原文件。
        </p>
        {error && (
          <p role="alert" className="knowledge-error">
            {error}
          </p>
        )}
        <div className="knowledge-actions">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            保留待确认
          </Button>
          <Button
            type="submit"
            disabled={busy || (!category && !course.trim() && !unlinked)}
          >
            {busy ? '正在保存…' : '确认并保存'}
          </Button>
        </div>
      </form>
    </section>
  );
}

export function KnowledgeReviewPanel({
  api,
  courses,
  revision,
  onChanged,
  onClose,
}: {
  api: KnowledgeDesktopApi;
  courses: KnowledgeCourse[];
  revision: number;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [result, setResult] = useState<ExplorerResult | null>(null),
    [query, setQuery] = useState(''),
    [source, setSource] = useState(''),
    [course, setCourse] = useState(''),
    [category, setCategory] = useState(''),
    [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Record<string, ExplorerFile>>({}),
    [editing, setEditing] = useState<ExplorerFile | null>(null),
    [targetCategory, setTargetCategory] = useState(''),
    [targetCourse, setTargetCourse] = useState(''),
    [targetUnlinked, setTargetUnlinked] = useState(false);
  const [preview, setPreview] = useState<
      { entry: ExplorerFile; change: ProfileOverrideChange | null }[] | null
    >(null),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const id = useId();
  const errorRef = useRef<HTMLParagraphElement>(null),
    previewRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  useEffect(() => {
    if (preview) previewRef.current?.scrollIntoView({ block: 'nearest' });
  }, [preview]);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      void api
        .browseExplorer({
          folderId: '',
          pendingOnly: true,
          query,
          sourceKey: source,
          course,
          category,
          offset,
          limit: 25,
        })
        .then((next) => {
          if (active) {
            setResult(next);
            if (offset && offset >= next.total) setOffset(0);
          }
        })
        .catch(() => active && setError('待确认列表读取失败，请刷新重试。'))
        .finally(() => active && setLoading(false));
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, query, source, course, category, offset, revision]);
  const sources = [
    ...new Map(
      result?.groups.flatMap((group) =>
        group.sources.map((item) => [item.source.key, item.source] as const),
      ),
    ).values(),
  ];
  const changeFilter = (set: (value: string) => void, value: string) => {
    set(value);
    setOffset(0);
    setSelected({});
    setPreview(null);
  };
  const selectedFiles = Object.values(selected);
  function prepare() {
    setError('');
    setPreview(
      selectedFiles.map((entry) => {
        const category =
          targetCategory ||
          (entry.categorySource === 'user' ||
          !['other', 'unknown'].includes(entry.category)
            ? entry.category
            : null);
        const courseName = targetUnlinked
          ? ''
          : targetCourse ||
            entry.course.courseName ||
            (entry.course.source === 'user' ? '' : null);
        return {
          entry,
          change:
            category || courseName !== null
              ? {
                  fileHash: entry.hash!,
                  value: {
                    category: category as DocumentCategory | null,
                    courseName,
                  },
                }
              : null,
        };
      }),
    );
  }
  return (
    <section className="knowledge-review-panel" aria-label="核对待确认">
      <header>
        <h3>核对待确认（{result?.reviewCount ?? '…'}）</h3>
        <Button variant="outline" disabled={busy} onClick={onClose}>
          返回资料库
        </Button>
      </header>
      <p>
        逐项核对，或选择资料后预览批量目标。相同 SHA-256
        的多个位置共用人工修正；扫描不会覆盖。
      </p>
      {error && (
        <p ref={errorRef} role="alert" className="knowledge-error">
          {error}
        </p>
      )}
      {notice && <output className="knowledge-notice">{notice}</output>}
      <fieldset
        disabled={busy || !!preview || !!editing}
        className="knowledge-review-filters"
      >
        <label>
          搜索待确认
          <input
            aria-label="搜索待确认"
            value={query}
            onChange={(event) => changeFilter(setQuery, event.target.value)}
          />
        </label>
        <label>
          来源目录
          <select
            aria-label="核对来源目录"
            value={source}
            onChange={(event) => changeFilter(setSource, event.target.value)}
          >
            <option value="">全部来源</option>
            {sources.map((source) => (
              <option key={source.key} value={source.key}>
                {source.path}
              </option>
            ))}
          </select>
        </label>
        <label>
          课程
          <select
            aria-label="核对课程筛选"
            value={course}
            onChange={(event) => changeFilter(setCourse, event.target.value)}
          >
            <option value="">全部课程</option>
            {result?.groups.map((group) => (
              <option key={group.course}>{group.course}</option>
            ))}
          </select>
        </label>
        <label>
          类别
          <select
            aria-label="核对类别筛选"
            value={category}
            onChange={(event) => changeFilter(setCategory, event.target.value)}
          >
            <option value="">全部类别</option>
            {DOCUMENT_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {DOCUMENT_CATEGORY_LABELS[category]}
              </option>
            ))}
          </select>
        </label>
      </fieldset>
      {!preview && (
        <>
          <div className="knowledge-actions">
            <Button
              variant="outline"
              disabled={busy || loading}
              onClick={() =>
                setSelected((value) => ({
                  ...value,
                  ...Object.fromEntries(
                    (result?.entries ?? []).map((entry) => [
                      entry.hash!,
                      entry,
                    ]),
                  ),
                }))
              }
            >
              选择本页
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setSelected({})}
            >
              清空选择
            </Button>
            <span>
              已选 {selectedFiles.length} 份（可跨页） · 当前匹配{' '}
              {result?.total ?? 0} 份
            </span>
          </div>
          <ul className="knowledge-review-list">
            {result?.entries.map((entry) => (
              <li key={entry.hash!}>
                <div className="knowledge-actions">
                  <label className="knowledge-review-check">
                    <input
                      type="checkbox"
                      aria-label={`选择 ${entry.name}`}
                      checked={!!selected[entry.hash!]}
                      disabled={busy}
                      onChange={(event) =>
                        setSelected((value) => {
                          const next = { ...value };
                          if (event.target.checked) next[entry.hash!] = entry;
                          else delete next[entry.hash!];
                          return next;
                        })
                      }
                    />
                    <strong>{entry.name}</strong>
                  </label>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => setEditing(entry)}
                  >
                    核对
                  </Button>
                </div>
                <p className="knowledge-path">来源：{entry.source.path}</p>
                <p>
                  {DOCUMENT_CATEGORY_LABELS[entry.category]} ·{' '}
                  {entry.course.courseName ?? '待确认'} ·{' '}
                  {entry.reviewReasons.join('；')}
                </p>
                {editing?.hash === entry.hash && (
                  <KnowledgeReviewEditor
                    key={entry.hash}
                    entry={entry}
                    api={api}
                    courses={courses}
                    onClose={() => setEditing(null)}
                    onSaved={() => {
                      setEditing(null);
                      setSelected({});
                      onChanged();
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
          {!loading && result?.total === 0 && <p>当前没有待确认资料。</p>}
          <div className="knowledge-actions">
            <Button
              variant="outline"
              disabled={!offset || busy}
              onClick={() => setOffset((value) => Math.max(0, value - 25))}
            >
              上一页
            </Button>
            <span>第 {Math.floor(offset / 25) + 1} 页</span>
            <Button
              variant="outline"
              disabled={busy || !result || offset + 25 >= result.total}
              onClick={() => setOffset((value) => value + 25)}
            >
              下一页
            </Button>
          </div>
          <fieldset
            disabled={busy || !!editing}
            className="knowledge-review-filters"
          >
            <label>
              批量目标类别
              <select
                aria-label="批量目标类别"
                value={targetCategory}
                onChange={(event) => setTargetCategory(event.target.value)}
              >
                <option value="">逐项采用当前类别（未知保持待确认）</option>
                {DOCUMENT_CATEGORIES.filter((item) => item !== 'unknown').map(
                  (category) => (
                    <option key={category} value={category}>
                      {DOCUMENT_CATEGORY_LABELS[category]}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label>
              批量目标课程
              <input
                aria-label="批量目标课程"
                list={`${id}-courses`}
                value={targetCourse}
                disabled={targetUnlinked}
                maxLength={160}
                placeholder="留空采用当前课程，未确定则保留"
                onChange={(event) => setTargetCourse(event.target.value)}
              />
            </label>
            <datalist id={`${id}-courses`}>
              {courses.map((course) => (
                <option key={course.id} value={course.name}>
                  {course.name}
                </option>
              ))}
            </datalist>
            <label className="knowledge-review-check">
              <input
                type="checkbox"
                checked={targetUnlinked}
                onChange={(event) => setTargetUnlinked(event.target.checked)}
              />
              明确不关联所选资料的课程
            </label>
            <Button
              variant="outline"
              disabled={!selectedFiles.length || selectedFiles.length > 200}
              onClick={prepare}
            >
              预览批量确认（{selectedFiles.length}）
            </Button>
          </fieldset>
        </>
      )}
      {preview && (
        <section
          ref={previewRef}
          className="knowledge-review-preview"
          aria-label="批量核对确认预览"
        >
          <h3>请确认以下 {preview.length} 份资料的目标</h3>
          <ul>
            {preview.map(({ entry, change }) => (
              <li key={entry.hash!}>
                <strong>{entry.name}</strong>
                <p className="knowledge-path">{entry.path}</p>
                <p>
                  目标类别：
                  {change?.value.category
                    ? DOCUMENT_CATEGORY_LABELS[change.value.category]
                    : '保持待确认'}{' '}
                  · 目标课程：
                  {change?.value.courseName === ''
                    ? '明确不关联'
                    : (change?.value.courseName ?? '保持待确认')}
                  {!change && '（本次不写入）'}
                </p>
              </li>
            ))}
          </ul>
          <p>
            只保存以上选择。无法确定的字段继续待确认。一次事务保存；失败不会被标记为全部成功。
          </p>
          <div className="knowledge-actions">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              取消批量确认
            </Button>
            <Button
              disabled={busy || !preview.some((row) => row.change)}
              onClick={() => {
                setBusy(true);
                setError('');
                const changes = preview.flatMap((row) =>
                  row.change ? [row.change] : [],
                );
                void api
                  .setProfileOverrides(changes)
                  .then((result) => {
                    setNotice(
                      `已保存 ${result.updated} 份资料的人工核对，未确定字段仍待确认。`,
                    );
                    setPreview(null);
                    setSelected({});
                    onChanged();
                  })
                  .catch(() =>
                    setError(
                      '保存未确认成功，请刷新后核对；没有标记为全部成功，当前选择和预览已保留。',
                    ),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              {busy ? '正在保存…' : '确认保存所选资料'}
            </Button>
          </div>
        </section>
      )}
    </section>
  );
}
