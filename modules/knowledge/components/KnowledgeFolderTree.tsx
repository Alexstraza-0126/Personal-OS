'use client';
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type {
  KnowledgeDesktopApi,
  KnowledgeFolder,
} from '../contracts/knowledge-types';
import type {
  ExplorerNode,
  ExplorerResult,
  ExplorerSource,
} from '../contracts/explorer/explorer-types';
import {
  DOCUMENT_CATEGORY_LABELS,
  type DocumentCategory,
} from '../contracts/analysis/analysis-types';
import { KnowledgeFileIcon, KnowledgeCategoryIcon } from './knowledge-icons';

type Props = {
  api: KnowledgeDesktopApi;
  folders: KnowledgeFolder[];
  folderId: string;
  directoryKey: string;
  virtual: boolean;
  course: string;
  sourceKey: string;
  category: string;
  groups: ExplorerResult['groups'];
  revision: number;
  onNavigate: (id: string, key: string) => void;
  onGroup: (course: string, sourceKey: string, category: string) => void;
};
export function KnowledgeFolderTree(props: Props) {
  const {
    api,
    folders,
    folderId,
    directoryKey,
    virtual,
    course,
    sourceKey,
    category,
    groups,
    revision,
    onNavigate,
    onGroup,
  } = props;
  const [catalog, setCatalog] = useState<Record<string, ExplorerNode[]>>({}),
    [expanded, setExpanded] = useState<Record<string, boolean>>({}),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void Promise.all(
      folders.map(
        async (root) =>
          [root.id, await api.listExplorerDirectories(root.id)] as const,
      ),
    )
      .then((values) => {
        if (active) {
          setCatalog(Object.fromEntries(values));
          setError('');
        }
      })
      .catch(() => active && setError('目录树读取失败，请刷新重试。'));
    return () => {
      active = false;
    };
  }, [api, folders, revision]);
  const toggle = (key: string, open: boolean) =>
    setExpanded((value) => ({ ...value, [key]: !open }));
  function navigate(node: ExplorerNode, nodes: ExplorerNode[]) {
    const parents: string[] = [];
    let parent = nodes.find((item) => item.key === node.parentKey);
    while (parent) {
      parents.push(`${node.folderId}:${parent.key}`);
      parent = nodes.find((item) => item.key === parent!.parentKey);
    }
    setExpanded((value) => ({
      ...value,
      ...Object.fromEntries(parents.map((key) => [key, true])),
    }));
    onNavigate(node.folderId, node.key);
  }
  function branch(node: ExplorerNode, nodes: ExplorerNode[]): React.ReactNode {
    const key = `${node.folderId}:${node.key}`,
      children = nodes.filter((child) => child.parentKey === node.key),
      open = expanded[key] ?? (!node.parentKey && node.folderId === folderId);
    const selected =
      !virtual &&
      node.folderId === folderId &&
      (node.key === directoryKey || (!directoryKey && !node.parentKey));
    return (
      <li key={key}>
        <div className="knowledge-directory-row">
          {children.length ? (
            <button
              type="button"
              className="knowledge-directory-toggle"
              aria-label={`${open ? '折叠' : '展开'} ${node.name}`}
              aria-expanded={open}
              onClick={() => toggle(key, open)}
            >
              {open ? (
                <ChevronDown aria-hidden="true" />
              ) : (
                <ChevronRight aria-hidden="true" />
              )}
            </button>
          ) : (
            <span aria-hidden="true" />
          )}
          <button
            type="button"
            className={`knowledge-directory-select${selected ? ' selected' : ''}`}
            aria-current={selected ? 'location' : undefined}
            title={node.path}
            onClick={() => navigate(node, nodes)}
          >
            <KnowledgeFileIcon directory />
            <span className="knowledge-directory-name">
              {node.name}
              {node.missing && '（已不存在）'}
            </span>
          </button>
        </div>
        {open && children.length > 0 && (
          <ul>{children.map((child) => branch(child, nodes))}</ul>
        )}
      </li>
    );
  }
  function groupBrowse(
    name: string,
    source: ExplorerSource | null,
    nextCategory = '',
  ) {
    setExpanded((value) => ({
      ...value,
      [`course:${name}`]: true,
      ...(source ? { [`source:${name}:${source.key}`]: true } : {}),
    }));
    onGroup(name, source?.key ?? '', nextCategory);
  }
  return (
    <aside className="knowledge-explorer-sidebar" aria-label="文件夹树">
      <h3>文件夹</h3>
      {error && <p role="alert">{error}</p>}
      <ul className="knowledge-tree-roots">
        {folders.map((root) => {
          const nodes = catalog[root.id] ?? [],
            node = nodes.find((node) => !node.parentKey);
          return node ? (
            branch(node, nodes)
          ) : (
            <li key={root.id}>
              <button onClick={() => onNavigate(root.id, '')}>
                {root.path}
              </button>
            </li>
          );
        })}
      </ul>
      {!folders.length && <p>添加已有文件夹即可开始。</p>}
      <h3>按课程整理</h3>
      <ul className="knowledge-tree-roots">
        {groups.map((group) => {
          const key = `course:${group.course}`,
            open = expanded[key] ?? false;
          return (
            <li key={key}>
              <div className="knowledge-directory-row">
                <button
                  type="button"
                  className="knowledge-directory-toggle"
                  aria-label={`${open ? '折叠' : '展开'}课程 ${group.course}`}
                  aria-expanded={open}
                  onClick={() => toggle(key, open)}
                >
                  {open ? <ChevronDown /> : <ChevronRight />}
                </button>
                <button
                  type="button"
                  className={`knowledge-directory-select${virtual && course === group.course && !sourceKey ? ' selected' : ''}`}
                  onClick={() => groupBrowse(group.course, null)}
                >
                  {group.course} ({group.total})
                </button>
              </div>
              {open && (
                <ul>
                  {group.sources.map((source) => {
                    const sourceId = `source:${group.course}:${source.source.key}`,
                      sourceOpen = expanded[sourceId] ?? false;
                    return (
                      <li key={sourceId}>
                        <div className="knowledge-directory-row">
                          <button
                            type="button"
                            className="knowledge-directory-toggle"
                            aria-label={`${sourceOpen ? '折叠' : '展开'}来源 ${source.source.name}`}
                            aria-expanded={sourceOpen}
                            onClick={() => toggle(sourceId, sourceOpen)}
                          >
                            {sourceOpen ? <ChevronDown /> : <ChevronRight />}
                          </button>
                          <button
                            type="button"
                            className={`knowledge-directory-select${virtual && sourceKey === source.source.key && !category ? ' selected' : ''}`}
                            title={source.source.path}
                            onClick={() =>
                              groupBrowse(group.course, source.source)
                            }
                          >
                            <KnowledgeFileIcon directory />
                            <span>
                              来源：{source.source.name} ({source.total})
                            </span>
                          </button>
                        </div>
                        {sourceOpen && (
                          <ul>
                            {source.categories.map((item) => (
                              <li key={item.category}>
                                <button
                                  type="button"
                                  className={`knowledge-category-tree${virtual && sourceKey === source.source.key && category === item.category ? ' selected' : ''}`}
                                  onClick={() =>
                                    groupBrowse(
                                      group.course,
                                      source.source,
                                      item.category,
                                    )
                                  }
                                >
                                  <KnowledgeCategoryIcon
                                    category={item.category as DocumentCategory}
                                  />
                                  {
                                    DOCUMENT_CATEGORY_LABELS[
                                      item.category as DocumentCategory
                                    ]
                                  }{' '}
                                  ({item.count})
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
