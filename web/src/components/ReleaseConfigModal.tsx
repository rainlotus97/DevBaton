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
  const [auth,setAuth]=useState<{url?:string;userCode?:string;status:string;login?:string;delay?:number;configured?:boolean;editable?:boolean;localPublisher?:boolean;localCredential?:string;pushTarget?:string}>();
  const [authError,setAuthError]=useState('');
  const [clientId,setClientId]=useState('');
  const [authBusy,setAuthBusy]=useState(false);
  const seq=React.useRef(0);
  const local=prMode==='local_branch';
  const wantsPR=!local && prMode!=='push';
  const savedRepo=repository.trim()===git.repository && provider===(git.provider||'github');
  const github=provider==='github' && savedRepo && !!git.repository;
  const hasLocal=auth?.localCredential==='gh' || auth?.localCredential==='environment';
  const remote=git.remote || 'origin';
  const pushWarning=github && !local && auth?.pushTarget && auth.pushTarget!=='match';
  const [advancedAuth,setAdvancedAuth]=useState(false);
  async function authorize(action:string){
    const ticket=++seq.current;
    setAuthBusy(true);setAuthError('');
    try{
      if(action==='configure'){
        const binding=info?.binding || (await deps.wf.projectInfo(projectId))?.binding;
        const res=await fetch('/onboarding',{method:'POST',headers:{'Content-Type':'application/json','X-UIForge-Inbox':'1'},
          body:JSON.stringify({projectId,action:'github',clientId:clientId.trim(),binding})});
        const data=await res.json();
        if(!res.ok)throw Error(data.error);
        setClientId('');setAdvancedAuth(false);
        action='status';
      }
      const next=await deps.wf.invoke(projectId,'github_device_auth',{action});
      if(seq.current===ticket)setAuth(old=>next.status==='connected'?{...old,...next,userCode:undefined,url:undefined}:next.status==='pending'?{...old,...next}:next);
    }catch(e){
      if(seq.current===ticket){
        if(action==='poll')setAuth(undefined);
        setAuthError(String(e instanceof Error?e.message:e));
      }
    }finally{if(seq.current===ticket)setAuthBusy(false);}
  }
  React.useEffect(()=>{
    if(!open||!github||!wantsPR||auth?.status!=='pending')return;
    const id=setTimeout(()=>authorize('poll'),1000*(auth.delay||5));
    return ()=>clearTimeout(id);
  },[open,github,wantsPR,auth]);
  React.useEffect(()=>{
    if(!open)return;
    setProvider(git.provider||'github');setRepository(git.repository||'');setTarget(git.target||git.branch||'dev');
    setBranchTemplate(git.branchTemplate||'codex/{runId}');setPrMode(git.prMode||'draft_pr');
    setMergeMethod(git.mergeMethod||'merge');setAutoDraftPR(!!git.autoDraftPR);setAutoMerge(!!git.autoMerge);
    setAdvancedAuth(false);setAuth(undefined); setAuthError('');setMessage('');setClientId('');setAuthBusy(false);
    if(git.repository&&(git.provider||'github')==='github')void authorize('status');
    return ()=>{seq.current++;};
  },[open,projectId,git.repository,git.provider]);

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
      subtitle={bi('本地开发与验收无需授权。保存设置不会立即推送。', 'Local work needs no authorization. Saving does not push code.')}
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
            <small>{bi('交付方式', 'Delivery mode')}</small>
            <select value={prMode} onChange={(e) => {setPrMode(e.target.value);if(e.target.value!=='draft_pr')setAutoDraftPR(false);if(['local_branch','push'].includes(e.target.value))setAutoMerge(false);}}>
              <option value="draft_pr">{bi('创建草稿 PR', 'Draft PR')}</option>
              <option value="ready_pr">{bi('创建正式 PR', 'Ready PR')}</option>
              <option value="push">{bi("仅推送分支","Push branch only")}</option>
              <option value="local_branch">{bi('仅保留本地分支', 'Local Branch Only')}</option>
            </select>
          </label>

        <small className="wb-sub">{local
          ? bi('仅在本机保留分支，不推送、不创建 PR。','Keep the branch locally without pushing or opening a PR.')
          : !wantsPR ? bi('使用本机 Git 凭据推送分支，不申请 PR 授权。','Push using Git credentials. No PR authorization needed.')
          : bi(`从新分支向 ${target || 'dev'} 提交${prMode==='draft_pr'?'草稿':''} PR。`,
              `Open a ${prMode==='draft_pr'?'draft ':''}PR targeting ${target || 'dev'}.`)}</small>
        {!local && <div className="db-release-fields">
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

        </div>}
        {pushWarning && <div className="wb-details" role="status">
          <strong>{bi('暂不能推送到 GitHub','GitHub push unavailable')}</strong>
          <div>{auth.pushTarget==='local'
            ? bi(`执行器的 ${remote} 指向本地目录。仅本地验收可忽略此提示。要提 PR，请先核对执行仓库的推送地址。`,
              `The runner's ${remote} points to a local folder. Ignore this for local acceptance. Check the runner push URL before opening a PR.`)
            : bi(`执行器的 ${remote} 缺失或与目标仓库不匹配，请检查 Git 推送地址。`,
              `The runner's ${remote} is missing or does not match the repository. Check its push URL.`)}</div>
          <small className="wb-sub">{bi('预期地址','Expected URL')} · https://github.com/{git.repository}.git</small>
        </div>}
        {provider==='github' && wantsPR && <div className="wb-details">
          <div className="wb-actions">
            <strong>{bi('GitHub 提审授权','GitHub PR access')}</strong>
            {!github ? <small>{bi('先保存目标仓库，再重新打开此页检测授权。','Save the repository and reopen to check credentials.')}</small>
              : !auth ? <button type="button" className="subtle" disabled={authBusy} onClick={()=>authorize('status')}>{authBusy?bi('检测中…','Checking…'):bi('重新检测','Check again')}</button>
              : !auth.localPublisher ? <small>{bi('此执行器未启用本地发布服务。','Local publishing is unavailable on this runner.')}</small>
              : auth.status==='connected' ? <span className="db-badge green">{bi('浏览器已授权','Connected')} {auth.login}</span>
              : auth.userCode ? <><code>{auth.userCode}</code><a target="_blank" rel="noreferrer" href={auth.url}>{bi('打开 GitHub 并输入此码 ↗','Enter this code on GitHub ↗')}</a></>
              : <>
                {hasLocal && <span className="db-badge green">{auth.localCredential==='gh'?'GitHub CLI':bi('环境凭据','Environment credential')}</span>}
                <button type="button" className="subtle" disabled={authBusy} onClick={()=>authorize('status')}>{bi('重新检测','Check again')}</button>
              </>}
            {github && auth?.status && auth.status!=='disconnected' &&
              <button type="button" className="subtle" onClick={async()=>{await authorize('forget');await authorize('status');}}>{bi('清除本次授权','Clear session')}</button>}
          </div>
          {github && auth?.localPublisher && auth.status==='disconnected' && <>
            <p className="wb-sub">{hasLocal
              ? bi('将复用本机凭据，无需填写 Client ID。推送和提审权限以仓库实际授权为准。','Using local credentials. No Client ID needed. Repository permissions still apply.')
              : auth.configured ? bi('点击浏览器授权，在 GitHub 确认设备码。','Authorize in your browser and confirm the device code on GitHub.')
              : bi('未检测到本机凭据。可在本机用 GitHub CLI 登录后重新检测，或使用下方的浏览器授权设置。','Sign in with GitHub CLI and check again, or set up browser authorization below.')}</p>
            {!hasLocal && !auth.configured && <code>gh auth login --hostname github.com --web</code>}
            {auth.configured && !advancedAuth && <button type="button" className="subtle" disabled={authBusy} onClick={()=>authorize('begin')}>{bi('浏览器授权','Authorize in browser')}</button>}
            {auth.editable && <details open={advancedAuth} onToggle={e=>setAdvancedAuth(e.currentTarget.open)}>
              <summary>{bi('高级 · 配置浏览器授权应用','Advanced · Browser authorization app')}</summary>
              <div className="wb-col" style={{gap:8,marginTop:8}}>
                <small>{bi('仅在使用自有 OAuth 应用时填写。请开启 Device Flow，复制公开的 Client ID。','Only for a custom OAuth app. Enable Device Flow and copy its public Client ID.')}</small>
                <a href="https://github.com/settings/developers" target="_blank" rel="noreferrer">{bi('打开 GitHub 应用设置 ↗','GitHub app settings ↗')}</a>
                <input aria-label="GitHub OAuth Client ID" placeholder={bi('请勿填写密钥或 Token','Never enter a secret or token')} value={clientId}
                  maxLength={29} autoComplete="off" onChange={e=>setClientId(e.target.value)}/>
                <button type="button" disabled={authBusy||!clientId.trim()} onClick={()=>authorize('configure')}>{bi('保存到本机','Save locally')}</button>
              </div>
            </details>}
          </>}
          {github && authError && <small role="alert">{authError}</small>}
          {github && auth?.localPublisher && (auth.configured || advancedAuth) && <small className="wb-sub">{bi('浏览器授权仅用于本次服务会话的仓库 API，推送使用 Git 凭据。','Browser access lasts for this server session. Push uses Git credentials.')}</small>}
        </div>}
        <div className="db-release-fields">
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

        {wantsPR && <>
          <label className="wb-col" style={{ gap: 4 }}>
            <small>{bi('合并方式', 'Merge Method')}</small>
            <select value={mergeMethod} onChange={(e) => setMergeMethod(e.target.value)}>
              <option value="merge">Merge Commit</option>
              <option value="squash">Squash</option>
              <option value="rebase">Rebase</option>
            </select>
          </label>


        <div className="wb-actions" style={{ gap: 16 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
            <input type="checkbox" disabled={prMode!=='draft_pr'} checked={autoDraftPR} onChange={(e) => setAutoDraftPR(e.target.checked)} />
            <span>{bi('自动提交草稿 PR', 'Auto PR')}</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
            <input type="checkbox" disabled={['local_branch','push'].includes(prMode)} checked={autoMerge} onChange={(e) => setAutoMerge(e.target.checked)} />
            <span>{bi('允许自动合入非保护分支', 'Auto Merge (non-protected)')}</span>
          </label>
        </div>

        </>}
        {message && <p className="wb-sub" style={{ margin: 0 }}>{message}</p>}
      </div>
    </DetailModal>
  );
};
