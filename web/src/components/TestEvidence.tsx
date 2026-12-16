import React from 'react';
import type { ArtifactRef, CheckEvidence, RunDetail, WorkbenchViewDeps } from '../types';
import { StepTimeline } from './StepTimeline';
import { VisualDiffCard } from './VisualDiffCard';

type ReadChunk=(ref:ArtifactRef,offset:number)=>Promise<{offset:number;size:number;base64:string;nextOffset:number|null}>;

export async function readAttachment(read: ReadChunk, ref: ArtifactRef) {
  const chunks: BlobPart[]=[];
  let offset: number|null=0;
  do {
    const chunk=await read(ref,offset);
    const bytes=Uint8Array.from(atob(chunk.base64),c=>c.charCodeAt(0));
    if(chunk.offset!==offset || chunk.size>64*1024*1024 ||
       (chunk.nextOffset===null?offset+bytes.length!==chunk.size:!bytes.length||offset+bytes.length!==chunk.nextOffset))
      throw new Error('工件分片不完整');
    chunks.push(bytes);
    offset=chunk.nextOffset;
  } while(offset!==null);
  const blob=new Blob(chunks,{type:ref.type||'application/octet-stream'});
  return ref.type==='image/png'?{url:URL.createObjectURL(blob)}:{text:await blob.text()};
}

export function TestEvidence({deps,projectId,run,check,replay}:{
  deps:WorkbenchViewDeps; projectId:string; run:RunDetail; check:CheckEvidence; replay?:{id:string}
}) {
  const read=React.useCallback<ReadChunk>((ref,offset)=>deps.wf.invoke(projectId,'read_run_artifact',
    {runId:run.id,ref,offset}),[deps.wf,projectId,run.id]);
  const history=(run.stageAttempts||[]).flatMap(a=>
    (a.result?.checks||[]).filter(c=>c.check===check.check&&c.visualDiff).map(c=>c.visualDiff!));
  if(history.at(-1)?.actualSha===check.visualDiff?.actualSha)history.pop();
  return <>
    {!!check.cases?.length && <StepTimeline replay={replay} runId={run.id} cases={check.cases} loadArtifact={ref=>readAttachment(read,ref)}/>}
    {check.visualDiff && <VisualDiffCard visualDiff={check.visualDiff} title={check.check}
      readArtifact={read} history={history}/>}
  </>;
}
