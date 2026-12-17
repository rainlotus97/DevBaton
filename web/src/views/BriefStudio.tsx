import {PlanDocuments} from '../components/PlanDocuments';
import { DesignSummary, type DesignUsage } from '../components/DesignSummary';
import React, { useEffect, useState } from 'react';
import type { BriefDetail, Project, ProjectInfo, WorkbenchViewDeps } from '../types';
import { bi, t } from '../lib/i18n';
import { LoadingBar, PageLoading } from '../components/DetailModal';
import { IconSparkle, IconUpload } from '../components/Icons';

interface BriefStudioProps {
  project: Project;
  briefId: string;
  info: ProjectInfo | null;
  deps: WorkbenchViewDeps;
  onReload: () => void;
}

function encodeFile(file: File): Promise<{ name: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve({ name: file.name, base64: result.split(',')[1] || '' });
    };
    reader.onerror = () => reject(Error(`${bi('无法读取 ', 'Failed to read ')}${file.name}`));
    reader.readAsDataURL(file);
  });
}

export const BriefStudio: React.FC<BriefStudioProps> = ({ project, briefId, info, deps, onReload }) => {
  const inbox = project.profile === 'inbox';
  const [checkedProposal,checkProposal]=useState('');
  const [selected,setSelected]=useState<Record<string,string>>({});
  const [query,setQuery]=useState('');
  const [designs,setDesigns]=useState<Array<{id:string;name:string;collection:string}>>([]);
  const [offset,setOffset]=useState(0);
  const [count,setCount]=useState(0);
  useEffect(()=>{
    setSelected({});setQuery('');setOffset(0);setDesigns([]);setCount(0);
  },[project.id,briefId]);
  useEffect(()=>{
    if(briefId)return;
    let live=true;
    const timer=setTimeout(()=>{
      deps.call('design_catalog',{projectId:project.id,query,offset,limit:12}).then(r=>{
        if(live){setDesigns(r.items||[]);setCount(r.total||0);}
      }).catch(()=>{if(live)setStatus('无法读取设计资料，请刷新后重试。');});
    },150);
    return ()=>{live=false;clearTimeout(timer);};
  },[project.id,briefId,query,offset]);
  const [note, setNote] = useState('');
  const [uploaded, setUploaded] = useState<File[]>([]);
  const [dragover, setDragover] = useState(false);
  const [status, setStatus] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [loading, setLoading] = useState(Boolean(briefId));
  const [brief, setBrief] = useState<BriefDetail | null>(null);
  const [usage,setUsage]=useState<DesignUsage>();
  const [extra, setExtra] = useState<File[]>([]);
  const [image,setImage]=useState<{key:string;url:string}>();
  const [reply, setReply] = useState('');
  const [activeTab, setActiveTab] = useState<'chat' | 'plan'>('chat');
  const [sseLive, setSseLive] = useState(false);
  const [sseTools, setSseTools] = useState<Array<{ name?: string; status?: string }>>([]);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(()=>{setExtra([]);setImage(undefined);setReply('');},[project.id,briefId]);
  useEffect(() => {
    if (!briefId) {
      setLoading(false);
      setBrief(null);
      setNote('');
      setUploaded([]);
      setStatus('');
      return;
    }

    let cancelled = false;
    setLoading(true);
    setStatus('');

    (async () => {
      try {
        const res: BriefDetail & {designUsage?:typeof usage} = inbox
          ? await deps.call('design_context', { projectId: project.id, briefId })
          : await deps.wf.invoke(project.id, 'get_brief', { briefId });
        if (cancelled) return;
        setBrief(res);
        setUsage(res.designUsage);
        setActiveTab(res.plan ? 'plan' : 'chat');
        setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setStatus(e instanceof Error ? e.message : 'Failed to load brief');
          setLoading(false);
        }
      }
    })();

    return () => { cancelled = true; };
  }, [project.id, briefId, inbox, deps, reloadNonce]);

  useEffect(() => {
    if (!briefId || inbox || typeof EventSource === 'undefined') return;
    const url = `/workflows/${encodeURIComponent(project.id)}/brief-events?briefId=${encodeURIComponent(briefId)}`;
    const es = new EventSource(url);
    es.onopen = () => setSseLive(true);
    es.onmessage = (evt) => {
      try {
        const data = JSON.parse(evt.data);
        if (Array.isArray(data?.tools)) setSseTools(data.tools);
        if (data?.done || data?.type === 'done' || data?.type === 'brief_updated') {
          setReloadNonce((n) => n + 1);
        }
      } catch {
        // Ignore keepalive frames
      }
    };
    es.onerror = () => {
      setSseLive(false);
    };
    return () => {
      setSseLive(false);
      es.close();
    };
  }, [project.id, briefId, inbox]);

  const appendFiles = (fileList: FileList | null) => {
    if (!fileList?.length) return;
    setUploaded((prev) => [...prev, ...Array.from(fileList)]);
  };

  if (!briefId) {
    const handleCreate = async () => {
      if (!note.trim() && !uploaded.length && !Object.keys(selected).length) {
        setStatus(bi('请填写需求描述或上传文档。', 'Enter a note or attach a document.'));
        return;
      }
      setSubmitting(true);
      setStatus(bi('正在保存…', 'Saving…'));
      try {
        const totalBytes = uploaded.reduce((s, f) => s + f.size, 0);
        if (totalBytes > 15 * 1024 * 1024) throw Error(bi('文档合计不能超过 15 MiB', 'Attachments exceed 15 MiB'));
        const files = await Promise.all(uploaded.map(encodeFile));
        const res=await deps.call('compose_brief',{projectId:project.id,local:inbox,note:note.trim(),files,
          designs:Object.entries(selected).map(([id,use])=>({id,use}))});
        deps.store.state.planSelection = { kind: 'brief', id: res.briefId };
        onReload();
      } catch (e) {
        setStatus(e instanceof Error ? e.message : 'Save failed');
        setSubmitting(false);
      }
    };

    return (
      <div className="db-brief-grid db-fade-in" style={{ height: '100%', minHeight: 0 }}>
        <section className="wb-card db-pane-card">
          <div className="wb-card-head" style={{ flex: 'none' }}>
            <h3>{bi('原始资料', 'Source Materials')}</h3>
            <span className="db-badge blue">{bi('可多选', 'Multi-file')}</span>
          </div>
          <div className="db-pane-scroll">
            <label
              className={`db-dropzone ${dragover ? 'dragover' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setDragover(true); }}
              onDragLeave={() => setDragover(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragover(false);
                appendFiles(e.dataTransfer.files);
              }}
            >
              <IconUpload />
              <strong>{bi('拖入或选择文档', 'Drop or choose documents')}</strong>
              <small>PNG · HTML · CSS · PDF · DOCX · Markdown · JSON · YAML</small>
              <input
                type="file"
                multiple
                hidden
                accept=".pdf,.docx,.md,.txt,.csv,.yaml,.yml,.json,.png,.html,.htm,.css"
                onChange={(e) => {
                  appendFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            {uploaded.length > 0 && (
              <div className="wb-actions">
                {uploaded.map((f, idx) => (
                  <button
                    key={`${f.name}-${idx}`}
                    type="button"
                    className="db-source-chip"
                    onClick={() => setUploaded((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <span>{f.name}</span>
                    <span>×</span>
                  </button>
                ))}
              </div>
            )}
            <div className="db-design-pick">
              <strong>关联设计 · 已选 {Object.keys(selected).length} 份</strong>
              <input type="search" value={query} onChange={e=>{setQuery(e.target.value);setOffset(0);}} placeholder="搜索稿件名称或收集组"/>
              {designs.map(d=><label key={d.id}>
                <input type="checkbox" checked={!!selected[d.id]} onChange={e=>{
                  const next={...selected};if(e.target.checked)next[d.id]='auto';else delete next[d.id];setSelected(next);
                }}/>
                <span>{d.name}<br/><small>{d.collection}</small></span>
                {selected[d.id]&&<select aria-label={d.name+' 的用途'} value={selected[d.id]} onChange={e=>setSelected({...selected,[d.id]:e.target.value})}>
                  <option value="auto">自动判断</option><option value="page">页面</option>
                  <option value="component">组件</option><option value="existing">复用</option>
                </select>}
              </label>)}
              {!count&&<small>可在设计资源中导入 SVG，或通过浏览器扩展收集设计稿。</small>}
              <div className="wb-actions">
                <button type="button" className="subtle" onClick={()=>setOffset(o=>Math.max(0,o-12))} disabled={!offset}>上一页</button>
                <button type="button" className="subtle" onClick={()=>setOffset(o=>o+12)} disabled={offset+12>=count}>下一页</button>
                <button type="button" className="subtle" onClick={()=>deps.call('design_catalog',{projectId:project.id,query,offset,limit:12}).then(r=>{setDesigns(r.items);setCount(r.total);}).catch(e=>setStatus(String(e)))}>刷新稿件</button>
              </div>
            </div>
            {info?.planningRules && (
              <div className="wb-details">
                <small className="wb-sub">{bi('项目规划约束', 'Planning Rules')}</small>
                <p style={{ margin: '4px 0 0', fontSize: 12 }}>{info.planningRules}</p>
              </div>
            )}
          </div>
        </section>

        <section className="wb-card db-pane-card">
          <div className="wb-card-head" style={{ flex: 'none' }}>
            <h2>{bi('发起新需求讨论', 'New Requirements Brief')}</h2>
            <span className="db-badge neutral">{bi('桌面对话 · MCP', 'Desktop MCP')}</span>
          </div>
          <div className="wb-actions" style={{ flex: 'none' }}>
            {[
              bi('梳理 Story', 'Structure Story'),
              bi('按设计拆分', 'Split by Design'),
              bi('补验收用例', 'Add Acceptance Cases')
            ].map((chip) => (
              <button
                key={chip}
                type="button"
                className="subtle"
                onClick={() => setNote((prev) => (prev ? `${prev}\n${chip}：` : `${chip}：`))}
              >
                <IconSparkle size={14} />
                <span>{chip}</span>
              </button>
            ))}
          </div>
          <div className="wb-form" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <textarea
              style={{ flex: 1, minHeight: 160 }}
              placeholder={bi('描述需要解决的问题、业务流程、边界条件与预期结果…', 'Describe the goal, flows, edge cases, and expected behavior…')}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className="wb-actions">
              <button type="button" className="primary" disabled={submitting} onClick={handleCreate}>
                {bi('保存资料并开始讨论', 'Save & Start Brief')}
              </button>
            </div>
            {status && <small className="wb-sub">{status}</small>}
          </div>
        </section>
      </div>
    );
  }

  if (!brief && loading) return <PageLoading />;
  if (!brief) return <div className="wb-card"><p className="wb-sub">{status || bi('未找到需求记录', 'Brief not found')}</p></div>;

  const noteText = typeof brief.note === 'string' ? brief.note : brief.original?.note;
  const sources = [...(brief.original?.sources || brief.sources || []),...(brief.supplements||[]),...(brief.addedDesigns||[])];
  const imageKey=JSON.stringify([project.id,brief.briefId,brief.version]);
  const previewImage=async(sourceId?:string)=>{
    try {
      const result=await deps.call('read_reference',{projectId:project.id,briefId:brief.briefId,version:brief.version,sourceId,detail:'image'});
      if(result?.type==='image/png')setImage({key:imageKey,url:'data:image/png;base64,'+result.base64});
    } catch(e){setStatus(String(e));}
  };
  const components = brief.original?.components || [];

  const handleSaveReply = async () => {
    if (!reply.trim()&&!extra.length) return;
    setSubmitting(true);
    setStatus(bi('保存中…', 'Saving…'));
    try {
      const files=await Promise.all(extra.map(encodeFile));
      const message=reply.trim()||bi('补充设计资料','Added design references');
      if (inbox) {
        await deps.call('design_turn', {
          projectId: project.id,
          briefId: brief.briefId,
          version: brief.version,
          message, files
        });
      } else {
        await deps.wf.invoke(project.id, 'brief_turn', {
          briefId: brief.briefId,
          version: brief.version,
          message, files
        });
      }
      setExtra([]);
      setReply('');
      setSubmitting(false);
      setReloadNonce((n) => n + 1);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Save failed');
      setSubmitting(false);
    }
  };

  const handleCopyPrompt = async () => {
    const cmd =
      '请使用 DevBaton design_context ' +
      JSON.stringify({ projectId: project.id, briefId: brief.briefId, version: brief.version }) +
      ' 读取需求资料并在当前对话继续澄清范围、任务依赖与验收用例，待我确认后再采纳保存。暂不开工。';
    try {
      await navigator.clipboard.writeText(cmd);
      setStatus(bi('已复制，请粘贴到当前对话。', 'Copied to clipboard.'));
    } catch {
      setStatus(cmd);
    }
  };

  const proposalKey=brief.briefId+'@'+brief.version;
  const requiresCheck=!!brief.plan?.documents;
  const handleAdopt = async () => {
    if(requiresCheck&&checkedProposal!==proposalKey)return;
    setSubmitting(true);
    setStatus(bi('采纳中…', 'Adopting…'));
    try {
      const adopted = await deps.wf.invoke(project.id, 'adopt_plan', {
        briefId: brief.briefId,
        version: brief.version
      });
      deps.store.state.planSelection = { kind: 'draft', id: adopted.draftId };
      onReload();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Adopt failed');
      setSubmitting(false);
    }
  };

  return (
    <div className="db-brief-grid db-fade-in" style={{ height: '100%', minHeight: 0 }}>
      <section className="wb-card db-pane-card">
        <div className="wb-card-head" style={{ flex: 'none' }}>
          <h3>{bi('原始资料与约束', 'Sources & Constraints')}</h3>
          <span className={`db-badge ${brief.proposed ? 'green' : 'blue'}`}>
            {brief.proposed ? bi('待确认提案', 'Proposed') : `v${brief.version}`}
          </span>
        </div>
        <div className="db-pane-scroll">
          {noteText && <pre className="wb-pre" style={{ marginTop: 0 }}>{noteText}</pre>}
          {(sources.length > 0 || components.length > 0) && (
            <div className="wb-actions">
              {sources.filter(s=>!components.some(c=>c.id===s.id)).map((s, i) => /\.png$/i.test(s.name||'') ?
                <button key={s.id} type="button" onClick={()=>previewImage(s.id)}>{s.name} ↗</button> : (
                <span key={`s-${i}`} className="db-badge neutral">{s.name || s.id || 'doc'}</span>
              ))}
              {components.map((c, i) => (
                <span key={`c-${i}`} className="db-badge purple">{c.name || c.id || 'SVG'}</span>
              ))}
            </div>
          )}
          {image?.key===imageKey&&<div><button onClick={()=>setImage(undefined)}>{bi('收起原图','Hide image')}</button><img src={image.url} style={{width:'100%'}} alt={bi('原始设计','Original design')}/></div>}
          {usage&&<DesignSummary usage={usage}/>}
          {brief.decisions && brief.decisions.length > 0 && (
            <details className="wb-details" open>
              <summary>{`${bi('已确认决策 · ', 'Confirmed Decisions · ')}${brief.decisions.length}`}</summary>
              <ul className="wb-step-list">
                {brief.decisions.map((d, i) => <li key={i}>{d}</li>)}
              </ul>
            </details>
          )}
          {brief.openQuestions && brief.openQuestions.length > 0 && (
            <details className="wb-details" open>
              <summary>{`${bi('待确认问题 · ', 'Open Questions · ')}${brief.openQuestions.length}`}</summary>
              <ul className="wb-step-list">
                {brief.openQuestions.map((q, i) => <li key={i}>{q}</li>)}
              </ul>
            </details>
          )}
          {info?.planningRules && (
            <div className="wb-details">
              <small className="wb-sub">{bi('项目规则', 'Project Rules')}</small>
              <p style={{ margin: '4px 0 0', fontSize: 12 }}>{info.planningRules}</p>
            </div>
          )}
        </div>
      </section>

      <section className="wb-card db-pane-card">
        <LoadingBar active={loading} />
        <div className="wb-card-head" style={{ flex: 'none' }}>
          <h2>{brief.title || brief.briefId}</h2>
          <span className="db-badge neutral">
            {sseLive && <span className="db-live-dot" />}
            {bi('桌面对话 · MCP 同步', 'Desktop MCP Sync')}
          </span>
        </div>

        {brief.plan && (
          <div className="wb-tabs" style={{ flex: 'none' }}>
            <button type="button" aria-pressed={activeTab === 'chat'} onClick={() => setActiveTab('chat')}>
              {`${bi('讨论记录', 'Discussion')}${brief.messages?.length ? ` · ${brief.messages.length}` : ''}`}
            </button>
            <button type="button" aria-pressed={activeTab === 'plan'} onClick={() => setActiveTab('plan')}>
              {bi('结构化提案', 'Proposed Plan')}
            </button>
          </div>
        )}

        {sseTools.length > 0 && (
          <div className="db-tool-row" style={{ flex: 'none' }}>
            {sseTools.slice(-5).map((tool, i) => (
              <span key={i} className={`db-tool-chip ${tool.status === 'done' ? 'done' : 'running'}`}>
                {tool.name || 'tool'}
              </span>
            ))}
          </div>
        )}

        <div className="db-pane-scroll">
          {activeTab === 'plan' && brief.plan ? (
            <div className="wb-col">
              <PlanDocuments plan={brief.plan} version={brief.version} />
              {requiresCheck&&brief.proposed&&<label style={{display:'flex',gap:8,alignItems:'center'}}>
                <input type="checkbox" style={{width:16,height:16}} data-testid="plan.confirm" checked={checkedProposal===proposalKey}
                  onChange={e=>checkProposal(e.target.checked?proposalKey:'')}/>
                {bi('已核对本版生成范围和验收标准','I reviewed this version and its acceptance criteria')}
              </label>}
              {brief.plan.behaviors && brief.plan.behaviors.length > 0 && (
                <div className="wb-details">
                  <strong style={{ fontSize: 13 }}>{`${bi('Story 行为规格', 'Behaviors')} · ${brief.plan.behaviors.length}`}</strong>
                  <ul className="wb-step-list">
                    {brief.plan.behaviors.map((b) => (
                      <li key={b.id}>
                        <b>{b.requirement || b.id}</b>
                        {b.flow ? ` — ${b.flow}` : ''}
                        {b.edgeCases ? ` (${bi('边界', 'Edge')}: ${b.edgeCases})` : ''}
                        {Boolean(b.architecture || b.codeDesign || b.flows) && (
                          <div className="wb-sub" style={{ marginTop: 4, fontSize: 11.5 }}>
                            {b.architecture ? (
                              <div>{`${bi('架构设计', 'Architecture')}: ${typeof b.architecture === 'string' ? b.architecture : JSON.stringify(b.architecture)}`}</div>
                            ) : null}
                            {b.codeDesign ? (
                              <div>{`${bi('代码设计', 'Code Design')}: ${typeof b.codeDesign === 'string' ? b.codeDesign : JSON.stringify(b.codeDesign)}`}</div>
                            ) : null}
                            {b.flows ? (
                              <div>{`${bi('流程设计', 'Flows')}: ${typeof b.flows === 'string' ? b.flows : JSON.stringify(b.flows)}`}</div>
                            ) : null}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="wb-details">
                <strong style={{ fontSize: 13 }}>{`${bi('任务拆分', 'Tasks')} · ${brief.plan.tasks?.length || 0}`}</strong>
                <ul className="wb-step-list">
                  {(brief.plan.tasks || []).map((task) => (
                    <li key={task.id}>
                      {`${task.id} · ${task.title || ''}${task.paths?.length ? ` (${task.paths.join(', ')})` : ''}`}
                    </li>
                  ))}
                </ul>
              </div>
              {brief.plan.cases && brief.plan.cases.length > 0 && (
                <div className="wb-details">
                  <strong style={{ fontSize: 13 }}>{`${bi('验收用例', 'Acceptance Cases')} · ${brief.plan.cases.length}`}</strong>
                  <ul className="wb-step-list">
                    {brief.plan.cases.map((c) => (
                      <li key={c.id}><details>
                        <summary style={{cursor:'pointer'}}>{`${c.id} · ${c.expected || ''}`}</summary>
                        <small>{[c.priority,c.category,c.check,c.precondition||bi('待核对前置条件','Check preconditions')].filter(Boolean).join(' · ')}</small>
                        <ol>{c.steps?.map((step,i)=><li key={i}>{[step.client,step.action,step.testId||step.target||step.path,
                          step.value??step.expected,step.status].filter(v=>v!=null).map(v=>typeof v==='object'?JSON.stringify(v):String(v)).join(' · ')}</li>)}</ol>
                      </details></li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <div className="wb-col">
              {!brief.messages?.length ? (
                <p className="wb-sub">
                  {bi('在桌面会话继续讨论，结果会自动回显到这里。', 'Continue in desktop chat; results sync back here automatically.')}
                </p>
              ) : (
                brief.messages.map((m, idx) => (
                  <div key={idx} className={`wb-bubble ${m.role === 'user' ? 'user' : ''}`}>
                    <small>{m.role === 'user' ? bi('你', 'You') : (m.agent || bi('桌面 Agent', 'Agent'))}</small>
                    <div>{m.text || ''}</div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <div className="wb-form" style={{ flex: 'none', paddingTop: 10, borderTop: '1px solid var(--line)' }}>
          <textarea
            rows={2}
            placeholder={bi('补充需求细节、回答待确认问题，或说明拆分调整要求…', 'Add details, answer open questions, or request plan adjustments…')}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
          />
          <div className="wb-actions">
            <label className="wb-sub">{extra.length ? extra.map(f=>f.name).join(', '):bi('＋ 补充附件','＋ Attach files')}
              <input hidden type="file" multiple accept=".png,.html,.htm,.css,.pdf,.docx,.md,.txt,.json" onChange={e=>setExtra(Array.from(e.target.files||[]))}/>
            </label>
            <button type="button" disabled={submitting} onClick={handleSaveReply}>
              {bi('保存补充', 'Save Reply')}
            </button>
            <button type="button" className="subtle" onClick={handleCopyPrompt}>
              {bi('复制讨论指令给当前对话', 'Copy Chat Prompt')}
            </button>
            {!inbox && brief.plan && !brief.draftId && (
              <button type="button" className="primary" data-testid="plan.adopt" disabled={submitting||requiresCheck&&checkedProposal!==proposalKey} onClick={handleAdopt}>
                {bi('采纳为可编辑草案', 'Adopt as Editable Draft')}
              </button>
            )}
            {brief.draftId && (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  deps.store.state.planSelection = { kind: 'draft', id: brief.draftId! };
                  onReload();
                }}
              >
                {bi('打开已采纳草案 →', 'Open Adopted Draft →')}
              </button>
            )}
          </div>
          {status && <small className="wb-sub">{status}</small>}
        </div>
      </section>
    </div>
  );
};
