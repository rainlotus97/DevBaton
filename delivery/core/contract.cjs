'use strict';
const actions=['task_board','project_usage','desktop_receipt','assistant_query','review_evidence','test_assets','run_digest','run_delta','workflow_settings','pending_work','close_run','configure_git_pr','revoke_merge','merge_pr','github_merge','verify_local_repair','observe_run','repair_review','release_preview','project_info','get_page_cases','get_test_ids','extend_budget','read_run_artifact','retest_candidate','list_drafts','get_draft','validate_draft','test_draft','approve_and_start','start_session_run','record_session_task','stage_session_local','check_session_local','submit_session_candidate','run_brief','run_status','list_runs','pause_run','resume_run','schedule_task','reassign','stop_attempt','acceptance_packet','request_changes','start_preview','stop_preview','accept_candidate'];
const version=1;
const boardSchema={type:'object',properties:{
  action:{type:'string',enum:['list','start','confirm']},
  ...Object.fromEntries(['permission','runId','unitId','revision'].map(name=>[name,{type:'string',minLength:1}]))
},required:['action'],additionalProperties:false};
function boardRequest(input){
  const fields=input?.action==='list'?['action',...(input.runId!==undefined?['runId']:[])]:['action','runId','unitId','revision',...(input?.action==='confirm'?['permission']:[])];
  if(!boardSchema.properties.action.enum.includes(input?.action)||fields.length!==Object.keys(input).length||
     !fields.every(k=>typeof input[k]==='string'&&input[k].trim()))throw Error('请刷新看板，核对任务和当前版本');
  return input;
}
module.exports={version,actions,boardSchema,boardRequest};
