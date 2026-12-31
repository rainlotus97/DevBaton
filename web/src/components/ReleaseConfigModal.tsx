import React, { useState } from 'react';
import type { ProjectInfo, WorkbenchViewDeps } from '../types';
import { bi } from '../lib/i18n';
import { StudioSelect, StudioSwitch } from './StudioControls';
import { DetailModal } from './DetailModal';

const radioStyle = (active:boolean):React.CSSProperties => ({
  appearance:'none', border:'1px solid '+(active?'var(--db-focus-accent)':'var(--muted)'),
  borderRadius:'50%', padding:2, backgroundClip:'content-box', cursor:'pointer',
  backgroundColor: active?'var(--db-focus-accent)':'transparent'
});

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
  const [editPush,setEditPush]=useState(false);
  const [protocol,setProtocol]=useState('https');
  const [pushError,setPushError]=useState('');
  const [updating,setUpdating]=useState(false);
  const pushUrl=(protocol==='ssh'?'git@github.com:':'https://github.com/')+git.repository+'.git';
  const modes=[
    ['local_branch',bi('仅保留本地分支','Local branch only'),bi('自己验收。代码留在本机，不上传。','Test privately. Nothing leaves this computer.')],
    ['push',bi('仅推送分支','Push branch only'),bi('让同事拉取代码。不创建评审请求。','Share the branch without requesting review.')],
    ['draft_pr',bi('创建草稿 PR','Draft PR'),bi('推送并征求意见。转为正式 PR 后才能合并。','Push for feedback. Mark ready before merging.')],
    ['ready_pr',bi('创建正式 PR','Ready PR'),bi('推送并进入正式评审。是否合并由策略决定。','Push for review. Merge policy still applies.')]
  ];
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
  async function fixPush(){
    if(updating || !github || auth?.pushTarget!=='local')return;
    setUpdating(true);setPushError('');
    try{
      const binding=info?.binding || (await deps.wf.projectInfo(projectId))?.binding;
      const res=await fetch('/onboarding',{method:'POST',headers:{'Content-Type':'application/json','X-UIForge-Inbox':'1'},
        body:JSON.stringify({action:'githubPush',projectId,binding,repository:git.repository,remote,protocol,confirmed:true})});
      const data=await res.json();
      if(!res.ok || data.pushTarget!=='match')throw Error(data.error || bi('修改失败，请重新检测','Check the push address again'));
      setEditPush(false);
      setAuth(old=>old && {...old,pushTarget:'match'});
      await authorize('status');
    }catch(error){
      setPushError(error instanceof Error ? error.message : bi('请重新检测推送地址','Recheck the push destination'));
    }finally{setUpdating(false);}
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
    setEditPush(false);setProtocol(git.preferredPushProtocol || 'https');setPushError('');
    setAdvancedAuth(false);setAuth(undefined); setAuthError('');setMessage('');setClientId('');setAuthBusy(false);
    if(git.repository&&(git.provider||'github')==='github')void authorize('status');
    return ()=>{seq.current++;};
  },[open,projectId,git.repository,git.provider,git.preferredPushProtocol]);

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
      onClose={()=>{if(!updating)onClose();}}
      footer={(
        <div className="wb-actions" style={{ justifyContent: 'space-between', width: '100%' }}>
          <button type="button" className="subtle" disabled={busy||updating||!!(pushWarning && editPush)} onClick={() => submit(false)}>
            {bi('预检预览', 'Preview')}
          </button>
          <div className="wb-actions">
            <button type="button" className="subtle" disabled={updating} onClick={onClose}>
              {bi('取消', 'Cancel')}
            </button>
            <button type="button" className="primary" disabled={busy||updating||!!(pushWarning && editPush)} onClick={() => submit(true)}>
              {bi('应用配置', 'Apply')}
            </button>
          </div>
        </div>
      )}
    >
      <div className="wb-col" style={{ gap: 10 }}>
        <fieldset className="db-delivery-modes" disabled={busy || updating}>
          <legend>{bi('交付方式','Delivery mode')}</legend>
          <div className="db-release-fields">
            {modes.map(([value,label,hint])=><label key={value} data-selected={prMode===value}>
              <input type="radio" name="release-mode" style={radioStyle(prMode===value)} checked={prMode===value} value={value}
                aria-label={label} onChange={()=>{
                  setEditPush(false); setPushError(''); setMessage(''); setPrMode(value);
                  if(value!=='draft_pr')setAutoDraftPR(false);
                  if(['local_branch','push'].includes(value))setAutoMerge(false);
                }}/>
              <span><strong>{label}</strong><small className="wb-sub">{hint}</small></span>
            </label>)}
          </div>
        </fieldset>
        {!local && <div className="db-release-fields">
        <div className="wb-col" style={{ gap: 4 }}>
          <small>{bi('代码托管平台', 'Forge Provider')}</small>
          <StudioSelect disabled={updating||busy} label={bi('代码托管平台','Forge Provider')} value={provider}
            onChange={value=>{setEditPush(false);setProvider(value);}}
            items={['GitHub','GitLab','Gitee','Gitea','Gerrit'].map(label=>({label,value:label.toLowerCase()}))}/>
        </div>

        <label className="wb-col" style={{ gap: 4 }}>
          <small>{bi('仓库路径 (owner/repo)', 'Repository (owner/repo)')}</small>
          <input
            type="text"
            disabled={updating} value={repository}
            placeholder="owner/repo"
            onChange={(e) => {setEditPush(false);setRepository(e.target.value);}}
          />
        </label>

        </div>}
        {pushWarning && <div className="wb-details db-push-fix">
          <strong>{bi('暂不能推送到 GitHub','GitHub push unavailable')}</strong>
          {auth.pushTarget==='local' ? <>
            <div>{bi(`执行器的 ${remote} 指向本地目录。可单独设置推送地址，继续从本地同步代码。`,
              `The runner's ${remote} is local. Set a separate push URL to keep fetching locally.`)}</div>
            {!editPush ? <div className="wb-actions">
              <button type="button" className="primary" disabled={busy || authBusy}
                onClick={()=>{setPushError('');setEditPush(true);}}>{bi('修改推送地址','Change push URL')}</button>
              <small className="wb-sub">{bi('只在本地验收可选「仅保留本地分支」','For local testing, choose Local branch only.')}</small>
            </div> : <>
              <div className="wb-actions">
                {['https','ssh'].map(p=><label key={p}>
                  <input type="radio" name="push-protocol" style={radioStyle(protocol===p)} value={p} checked={protocol===p}
                    disabled={updating} onChange={()=>setProtocol(p)}/>{p.toUpperCase()}
                </label>)}
                <small className="wb-sub">{protocol==='ssh'
                  ? bi('适合已配置 GitHub SSH 密钥的电脑。','Use an existing GitHub SSH key.')
                  : bi('使用本机 Git 的 HTTPS 凭据。','Use Git HTTPS credentials.')}</small>
              </div>
              <code>{pushUrl}</code>
              <small>{bi(`确认后立即修改执行仓库的 ${remote} 推送地址。不会推送、创建 PR 或保存其他表单改动。`,
                `Update the runner's ${remote} push URL immediately. No push, PR or other form changes.`)}</small>
              <div className="wb-actions">
                <button type="button" className="primary" disabled={updating || authBusy} onClick={fixPush}>
                  {updating ? bi('正在核对…','Checking…') : bi('确认修改推送地址','Confirm push URL')}</button>
                <button type="button" className="subtle" disabled={updating} onClick={()=>setEditPush(false)}>{bi('暂不修改','Keep current URL')}</button>
              </div>
              {pushError && <div role="alert">{pushError}</div>}
            </>}
          </> : <>
            <div>{bi(`请在执行仓库核对 ${remote} 的推送地址。缺失或已有其他推送目标时，工作台不会自动覆盖。`,
              `Check the runner's ${remote} push URL. Missing or conflicting remotes are never replaced.`)}</div>
            <code>https://github.com/{git.repository}.git</code>
          </>}
          {!wantsPR && <button type="button" className="subtle" disabled={updating || authBusy} onClick={()=>authorize('status')}>{bi('重新检测','Check again')}</button>}
        </div>}
        {github && !local && auth?.pushTarget==='match' && <div className="wb-actions" role="status">
          <span className="db-badge green">{bi('推送地址已匹配','Push URL matches')}</span>
          <small className="wb-sub">{bi(`尚未推送。发布时还会核对权限和 ${target || 'dev'} 分支基线。`,
            `No push performed. Permissions and the ${target || 'dev'} base are checked at publication.`)}</small>
        </div>}
        {provider==='github' && wantsPR && <div className="wb-details">
          <div className="wb-actions">
            <strong>{bi('GitHub 提审授权','GitHub PR access')}</strong>
            {!github ? <small>{bi('先保存目标仓库，再重新打开此页检测授权。','Save the repository and reopen to check credentials.')}</small>
              : !auth ? <button type="button" className="subtle" disabled={authBusy||updating} onClick={()=>authorize('status')}>{authBusy?bi('检测中…','Checking…'):bi('重新检测','Check again')}</button>
              : !auth.localPublisher ? <small>{bi('此执行器未启用本地发布服务。','Local publishing is unavailable on this runner.')}</small>
              : auth.status==='connected' ? <span className="db-badge green">{bi('浏览器已授权','Connected')} {auth.login}</span>
              : auth.userCode ? <><code>{auth.userCode}</code><a target="_blank" rel="noreferrer" href={auth.url}>{bi('打开 GitHub 并输入此码 ↗','Enter this code on GitHub ↗')}</a></>
              : <>
                {hasLocal && <span className="db-badge green">{auth.localCredential==='gh'?'GitHub CLI':bi('环境凭据','Environment credential')}</span>}
                <button type="button" className="subtle" disabled={authBusy||updating} onClick={()=>authorize('status')}>{bi('重新检测','Check again')}</button>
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
            {auth.configured && !advancedAuth && <button type="button" className="subtle" disabled={authBusy||updating} onClick={()=>authorize('begin')}>{bi('浏览器授权','Authorize in browser')}</button>}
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
          <div className="wb-col" style={{ gap: 4 }}>
            <small>{bi('合并方式', 'Merge Method')}</small>
            <StudioSelect value={mergeMethod} label={bi('合并方式','Merge Method')} onChange={setMergeMethod} disabled={busy}
              items={[{value:'merge',label:'Merge Commit'},{value:'squash',label:'Squash'},{value:'rebase',label:'Rebase'}]}/>
          </div>
          <div className="wb-actions" style={{gap:16}}>
            {prMode==='draft_pr' && <label style={{display:'flex',alignItems:'center',gap:8}}>
              <StudioSwitch label={bi('自动提交草稿 PR','Auto draft PR')} checked={autoDraftPR} onChange={setAutoDraftPR} disabled={busy}/>
              {bi('自动提交草稿 PR','Auto draft PR')}
            </label>}
            <label style={{display:'flex',alignItems:'center',gap:8}}>
              <StudioSwitch label={bi('允许自动合入非保护分支','Allow auto merge on unprotected branches')}
                checked={autoMerge} onChange={setAutoMerge} disabled={busy}/>
              {bi('允许自动合入非保护分支','Allow auto merge on unprotected branches')}
            </label>
          </div>
          <small className="wb-sub">{prMode==='ready_pr' && provider==='github'
            ? bi('开工时单独授权本轮计划。TDD、适用的契约与深浅色检查、独立评审和仓库 CI 全部通过后自动合入，再由你体验并归档。',
              'Authorize this plan at start. TDD, applicable contracts and theme checks, independent reviews and CI must pass before merging. Try the result before archiving.')
            : bi('自动提交草稿不授权合入。无人值守流程需要 GitHub 正式 PR 和本轮计划授权。',
              'Draft creation never authorizes merging. Unattended delivery requires a ready GitHub PR and approval for this plan.')}</small>
        </>}
        {message && <p className="wb-sub" style={{ margin: 0 }}>{message}</p>}
      </div>
    </DetailModal>
  );
};
