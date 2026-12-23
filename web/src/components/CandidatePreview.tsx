import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {bi} from '../lib/i18n';
import type {WorkbenchViewDeps} from '../types';

type Props = {
  projectId: string;
  deps: WorkbenchViewDeps;
  request: {runId:string; candidateSha?:string; acceptanceKey?:string};
  busy: boolean;
};

// Mounted only for one acceptance key. The reviewed app runs on its own
// loopback origin and cannot navigate the workbench or approve a candidate.
export function CandidatePreview({projectId, deps, request, busy}: Props) {
  const [target,setTarget] = useState<{url:string; simulation:boolean}>();
  const [error,setError] = useState('');
  const [pending,setPending] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const alive = useRef(true);
  const started = useRef(false);
  const stop = async () => {
    if (!started.current) return;
    started.current = false;
    try {
      await deps.wf.invoke(projectId,'stop_preview',{runId:request.runId});
    } catch (e) {
      if (alive.current) setError(String(e));
    }
  };
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; void stop(); };
  }, []);
  useEffect(() => {
    if (target) dialog.current?.showModal();
  }, [target]);
  const open = async () => {
    setPending(true);
    setError('');
    try {
      const result = await deps.wf.invoke(projectId,'start_preview',request);
      started.current = true;
      if (!alive.current) return await stop();
      const url = new URL(result.url);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
          url.origin === location.origin || url.username || url.password ||
          (result.candidateSha && result.candidateSha !== request.candidateSha)) {
        throw Error(bi('预览地址或候选版本不匹配。','Unexpected preview origin or revision.'));
      }
      setTarget({url:url.href,simulation:!!result.simulation});
    } catch (e) {
      await stop();
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current) setPending(false);
    }
  };
  const close = async () => {
    setTarget(undefined);
    setPending(true);
    await stop();
    if (alive.current) setPending(false);
  };
  return <>
    <button type="button" data-testid="accept.preview" onClick={open} disabled={busy || pending || !!target}>
      {pending ? bi('处理中…','Working…') : bi('预览候选版本','Preview candidate')}
    </button>
    {error && <span role="alert">{error}</span>}
    {target && createPortal(
      <dialog ref={dialog} className="db-preview" aria-labelledby="preview-title" onClose={close}>
        <header>
          <div><strong id="preview-title">{target.simulation ? bi('模拟预览','Simulation') : bi('候选版本预览','Candidate preview')}</strong>
            <code>{request.candidateSha?.slice(0,9)}</code>
            <p>{target.simulation ? bi('演练数据与真实项目隔离。关闭预览后，在原页面完成验收。','Isolated examples. Return to the original page to accept.')
              : bi('关闭预览后可继续验收或退回修复。','Close to continue acceptance or request changes.')}</p></div>
          <button type="button" onClick={()=>dialog.current?.close()}>{bi('返回验收','Back to acceptance')}</button>
        </header>
        <iframe title={bi('候选应用','Candidate app')} data-testid="preview.candidate"
          referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms" src={target.url}/>
      </dialog>,document.body)}
  </>;
}
