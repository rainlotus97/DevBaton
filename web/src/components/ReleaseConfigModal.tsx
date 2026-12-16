import React, { useState } from 'react';
import type { ProjectInfo, WorkbenchViewDeps } from '../types';
import { bi } from '../lib/i18n';
import { DetailModal } from './DetailModal';

export interface ReleaseConfigModalProps {
  open: boolean;
  projectId: string;
  info?: ProjectInfo | null;
  deps: WorkbenchViewDeps;
  onClose: () => void;
  onSaved: () => void;
}

export const ReleaseConfigModal: React.FC<ReleaseConfigModalProps> = ({
  open,
  projectId,
  info,
  deps,
  onClose,
  onSaved
}) => {
  const git = info?.git || {};
  const [provider, setProvider] = useState(git.provider || 'github');
  const [repository, setRepository] = useState(git.repository || '');
  const [target, setTarget] = useState(git.target || git.branch || 'dev');
  const [branchTemplate, setBranchTemplate] = useState(git.branchTemplate || 'codex/{runId}');
  const [prMode, setPrMode] = useState(git.prMode || 'draft_pr');
  const [mergeMethod, setMergeMethod] = useState(git.mergeMethod || 'merge');
  const [autoDraftPR, setAutoDraftPR] = useState(Boolean(git.autoDraftPR));
  const [autoMerge, setAutoMerge] = useState(Boolean(git.autoMerge));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [auth,setAuth]=useState<{url?:string;userCode?:string;status:string;login?:string;delay?:number}>();
  const [authError,setAuthError]=useState('');
  async function authorize(action:string){
    setAuthError('');
    try{setAuth(await deps.wf.invoke(projectId,'github_device_auth',{action}));}
    catch(e){setAuth(undefined);setAuthError(String(e));}
  }
  React.useEffect(()=>{
    if(!open||provider!=='github'||auth?.status!=='pending')return;
    const id=setTimeout(()=>authorize('poll'),1000*(auth.delay||5));
    return ()=>clearTimeout(id);
  },[open,provider,auth]);
  React.useEffect(()=>{
    if(!open)return;
    setProvider(git.provider||'github');setRepository(git.repository||'');setTarget(git.target||git.branch||'dev');
    setBranchTemplate(git.branchTemplate||'codex/{runId}');setPrMode(git.prMode||'draft_pr');
    setMergeMethod(git.mergeMethod||'merge');setAutoDraftPR(!!git.autoDraftPR);setAutoMerge(!!git.autoMerge);
    setAuth(undefined); setAuthError('');setMessage('');
    if(git.repository&&git.provider==='github')void authorize('status');
  },[open,projectId]);

  const submit = async (apply: boolean) => {
    setBusy(true);
    setMessage('');
    try {
      const res = await deps.wf.invoke(projectId, 'configure_git_pr', {
        provider,
        ...(repository.trim() ? { repository: repository.trim() } : {}),
        target: target.trim() || 'dev',
        branchTemplate: branchTemplate.trim() || 'codex/{runId}',
        prMode,
        mergeMethod,
        autoDraftPR,
        autoMerge,
        apply
      });
      if (apply && res?.applied) {
        setMessage(bi('已保存发布配置', 'Release configuration saved'));
        onSaved();
        onClose();
      } else {
        setMessage(bi(
          `预览分支模板: ${res?.preview?.github?.branchTemplate || branchTemplate} · 目标 ${res?.preview?.target || target}`,
          `Preview branch: ${res?.preview?.github?.branchTemplate || branchTemplate} -> ${res?.preview?.target || target}`
        ));
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : bi('保存配置失败', 'Configuration failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DetailModal
      open={open}
      title={bi('Git 与发布策略配置', 'Git & Release Policy')}
      subtitle={bi('配置代码平台、分支命名模板、PR 模式与合并方式', 'Configure forge, branch template, PR mode, and merge method')}
      onClose={onClose}
      footer={(
        <div className="wb-actions" style={{ justifyContent: 'space-between', width: '100%' }}>
          <button type="button" className="subtle" disabled={busy} onClick={() => submit(false)}>
            {bi('预检预览', 'Preview')}
          </button>
          <div className="wb-actions">
            <button type="button" className="subtle" onClick={onClose}>
              {bi('取消', 'Cancel')}
            </button>
            <button type="button" className="primary" disabled={busy} onClick={() => submit(true)}>
              {bi('应用配置', 'Apply')}
            </button>
          </div>
        </div>
      )}
    >
      <div className="wb-col" style={{ gap: 10 }}>
        <label className="wb-col" style={{ gap: 4 }}>
          <small>{bi('代码托管平台', 'Forge Provider')}</small>
          <select value={provider} onChange={(e) => setProvider(e.target.value)}>
            <option value="github">GitHub</option>
            <option value="gitlab">GitLab</option>
            <option value="gitee">Gitee (码云)</option>
            <option value="gitea">Gitea</option>
            <option value="gerrit">Gerrit</option>
          </select>
        </label>

        <label className="wb-col" style={{ gap: 4 }}>
          <small>{bi('仓库路径 (owner/repo)', 'Repository (owner/repo)')}</small>
          <input
            type="text"
            value={repository}
            placeholder="owner/repo"
            onChange={(e) => setRepository(e.target.value)}
          />
        </label>

        {provider==='github' && !['push','local_branch'].includes(prMode)&&<div className="wb-details">
          <div className="wb-actions">
            <strong>GitHub API</strong>
            {auth?.status==='connected'?<span className="db-badge green">已授权 {auth.login}</span>:auth?.userCode?
              <><code>{auth.userCode}</code><a target="_blank" rel="noreferrer" href={auth.url}>打开 GitHub 并输入此码 ↗</a></>:
              <button type="button" onClick={()=>authorize('begin')}>浏览器授权</button>}
            {auth?.status&&auth.status!=='disconnected'&&<button type="button" className="subtle" onClick={()=>authorize('forget')}>清除本次授权</button>}
          </div>
          <small className="wb-sub">{authError||'授权仅用于已配置仓库的 API，限本次服务会话。推送使用本机 Git 凭据。'}</small>
        </div>}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label className="wb-col" style={{ gap: 4 }}>
            <small>{bi('合入目标分支', 'Target Branch')}</small>
            <input type="text" value={target} onChange={(e) => setTarget(e.target.value)} />
          </label>

          <label className="wb-col" style={{ gap: 4 }}>
            <small>{bi('新建分支模板', 'Branch Template')}</small>
            <input
              type="text"
              value={branchTemplate}
              placeholder="codex/{runId}"
              onChange={(e) => setBranchTemplate(e.target.value)}
            />
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label className="wb-col" style={{ gap: 4 }}>
            <small>{bi('PR / 分支策略', 'PR Mode')}</small>
            <select value={prMode} onChange={(e) => {setPrMode(e.target.value);if(e.target.value!=='draft_pr')setAutoDraftPR(false);if(['local_branch','push'].includes(e.target.value))setAutoMerge(false);}}>
              <option value="draft_pr">{bi('创建 Draft PR', 'Draft PR')}</option>
              <option value="ready_pr">{bi('直接创建 Ready PR', 'Ready PR')}</option>
              <option value="push">{bi("仅推送分支","Push branch only")}</option>
              <option value="local_branch">{bi('仅保留本地分支', 'Local Branch Only')}</option>
            </select>
          </label>

          <label className="wb-col" style={{ gap: 4 }}>
            <small>{bi('合并方式', 'Merge Method')}</small>
            <select value={mergeMethod} onChange={(e) => setMergeMethod(e.target.value)}>
              <option value="merge">Merge Commit</option>
              <option value="squash">Squash</option>
              <option value="rebase">Rebase</option>
            </select>
          </label>
        </div>

        <div className="wb-actions" style={{ gap: 16 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
            <input type="checkbox" disabled={prMode!=='draft_pr'} checked={autoDraftPR} onChange={(e) => setAutoDraftPR(e.target.checked)} />
            <span>{bi('自动提交 PR', 'Auto PR')}</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
            <input type="checkbox" disabled={['local_branch','push'].includes(prMode)} checked={autoMerge} onChange={(e) => setAutoMerge(e.target.checked)} />
            <span>{bi('允许非主干自动合并', 'Auto Merge (non-protected)')}</span>
          </label>
        </div>

        {message && <p className="wb-sub" style={{ margin: 0 }}>{message}</p>}
      </div>
    </DetailModal>
  );
};
