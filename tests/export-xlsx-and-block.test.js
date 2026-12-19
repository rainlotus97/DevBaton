'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { unzipSync, strFromU8 } = require('fflate');

const { exportXlsx } = require('../delivery/export-xlsx.cjs');
const { accounted, summary } = require('../delivery/qa-report.cjs');
const { handleCaseResults, summarize } = require('../delivery/desktop/case-results.cjs');
const qaSchema = require('../delivery/qa.schema.json');

test('exportXlsx generates valid OOXML .xlsx from testcase-xlsx JSON with merges and data validation', () => {
  const result = exportXlsx({
    ir: { 'FR-AUTH-001': '用户登录与异常' },
    sr: {
      'FR-AUTH-001.1': '用户可以使用邮箱密码登录',
      'FR-AUTH-001.2': '第三方超时提示友好错误'
    },
    cases: [
      {
        sr: 'FR-AUTH-001.1',
        type: '功能',
        title: '正常登录成功',
        pre: '已注册用户',
        steps: '1. 输入正确邮箱密码\n2. 点击登录',
        expect: '进入首页',
        priority: 'P0'
      },
      {
        sr: 'FR-AUTH-001.1',
        type: '异常',
        title: '密码错误提示',
        pre: '已注册用户',
        steps: '1. 输入错误密码\n2. 点击登录',
        expect: '提示密码错误',
        priority: 'P1'
      },
      {
        sr: 'FR-AUTH-001.2',
        type: '异常',
        title: '第三方服务超时',
        pre: 'Mock 环境无法构造超时',
        steps: '1. 触发第三方认证',
        expect: '提示网络超时',
        priority: 'P2'
      }
    ],
    mode: 'blank'
  });

  assert.equal(result.filename, 'testcases.xlsx');
  assert.equal(result.count, 3);
  const files = unzipSync(Buffer.from(result.base64, 'base64'));
  assert.ok(files['[Content_Types].xml']);
  assert.ok(files['xl/workbook.xml']);
  assert.ok(files['xl/styles.xml']);
  assert.ok(files['xl/worksheets/sheet1.xml']);

  const workbook = strFromU8(files['xl/workbook.xml']);
  assert.match(workbook, /name="测试用例"/);

  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /TC-001\.1-01/);
  assert.match(sheet, /TC-001\.1-02/);
  assert.match(sheet, /TC-001\.2-01/);
  assert.match(sheet, /mergeCell ref="B2:B4"/);
  assert.match(sheet, /mergeCell ref="D2:D3"/);
  assert.match(sheet, /Pass,Failed,Block/);
  assert.match(sheet, /sqref="L2:L4"/);
});

test('exportXlsx maps unified DevBaton draft behaviors, structured steps, and PASS/FAIL/BLOCK results', () => {
  const result = exportXlsx({
    title: 'devbaton-demo',
    mode: 'with_results',
    draft: {
      behaviors: [
        {
          id: 'FR-UI-001.1',
          requirement: '导出用例按钮可用',
          cases: ['case-ok', 'case-block']
        }
      ],
      cases: [
        {
          id: 'case-ok',
          expected: '点击导出按钮下载 xlsx',
          caseType: '功能',
          priority: 'P0',
          steps: [
            { action: 'go', path: '/?view=tests' },
            { action: 'click', testId: 'export-xlsx' },
            { action: 'text', testId: 'export-status', value: '已导出' }
          ]
        },
        {
          id: 'case-block',
          expected: '第三方服务返回 503 时提示降级',
          caseType: '异常',
          priority: 'P2',
          steps: [
            { action: 'response', method: 'GET', path: '/api/external', status: 503 }
          ]
        }
      ]
    },
    results: {
      'case-ok': { status: 'PASS', remark: '自动验证通过' },
      'case-block': { status: 'BLOCK', remark: '本地桩接口恒定 200，无法构造 503' }
    }
  });

  assert.equal(result.filename, 'devbaton-demo-results.xlsx');
  assert.equal(result.count, 2);
  const sheet = strFromU8(unzipSync(Buffer.from(result.base64, 'base64'))['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /打开页面：\/\?view=tests/);
  assert.match(sheet, /点击控件 \[export-xlsx\]/);
  assert.match(sheet, /Pass/);
  assert.match(sheet, /Block/);
  assert.match(sheet, /本地桩接口恒定 200，无法构造 503/);
});

test('qa-report and schema allow PASS + BLOCK combination and reject FAIL', () => {
  assert.ok(qaSchema.properties.cases.items.properties.status.enum.includes('BLOCK'));
  const functional = [
    { id: 'c1', lastAssertion: { testId: 'btn-1' } },
    { id: 'c2', lastAssertion: { testId: 'btn-2' } }
  ];
  const passPlusBlock = {
    status: 'PASS',
    caseId: null,
    summary: 'c1 passed, c2 blocked by environment',
    cases: [
      { id: 'c1', lastControl: 'btn-1', status: 'PASS', reason: 'Verified' },
      { id: 'c2', lastControl: 'btn-2', status: 'BLOCK', reason: 'Mock API never errors' }
    ]
  };
  assert.equal(accounted(passPlusBlock, functional), true);
  assert.match(summary(passPlusBlock), /1\/2 条通过，1 条阻塞/);

  const withFail = {
    status: 'FAIL',
    caseId: 'c1',
    summary: 'c1 failed',
    cases: [
      { id: 'c1', lastControl: 'btn-1', status: 'FAIL', reason: 'Wrong label' },
      { id: 'c2', lastControl: 'btn-2', status: 'BLOCK', reason: 'Mock API never errors' }
    ]
  };
  assert.equal(accounted(withFail, functional), true);
  assert.match(summary(withFail), /0\/2 条通过，1 条阻塞/);
  assert.match(summary(withFail), /Wrong label/);
});

test('case-results enforces BLOCK/FAIL reason and keeps BLOCK visible alongside PASS', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-case-results-'));
  try {
    assert.throws(
      () => handleCaseResults({ projectId: 'demo', draftId: 'd1', action: 'set', caseId: 'c1', status: 'BLOCK', remark: '' }, root),
      /必须填写原因说明/
    );
    handleCaseResults({ projectId: 'demo', draftId: 'd1', action: 'set', caseId: 'c1', status: 'PASS', remark: 'OK' }, root);
    const saved = handleCaseResults({ projectId: 'demo', draftId: 'd1', action: 'set', caseId: 'c2', status: 'BLOCK', remark: '环境无法触发异常' }, root);
    const agg = summarize([{ id: 'c1' }, { id: 'c2' }], saved.results);
    assert.equal(agg.overall, 'BLOCK');
    assert.equal(agg.pass, 1);
    assert.equal(agg.block, 1);
    assert.equal(agg.fail, 0);

    const withFail = handleCaseResults({ projectId: 'demo', draftId: 'd1', action: 'set', caseId: 'c1', status: 'FAIL', remark: '按钮无响应' }, root);
    assert.equal(summarize([{ id: 'c1' }, { id: 'c2' }], withFail.results).overall, 'FAIL');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('manual marks are versioned and cannot rewrite a failed automated case in exports',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'baton-export-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {resolveDraftExportData}=require('../delivery/desktop/case-results.cjs');
  const args={projectId:'test',draftId:'draft',mode:'with_results'};
  const save={...args,action:'set',caseId:'c1',status:'PASS'};
  handleCaseResults(save,root);
  assert.deepEqual(handleCaseResults({...args,draftVersion:2},root).results,{});
  handleCaseResults({...save,draftVersion:2},root);
  const registry={resolve:async()=>({id:'test',call:async key=>({
    get_draft:{draft:{},draftVersion:2},
    list_runs:{runs:[{id:'r1',draftId:'draft',draftVersion:1},{id:'r2',draftId:'draft',draftVersion:2}]},
    run_status:{evidence:[{cases:[{id:'c1',status:'FAIL',summary:'Mismatch'}]}]}
  })[key]})};
  await assert.rejects(resolveDraftExportData(registry,{...args,runId:'r1'},root),/版本/);
  const manual=await resolveDraftExportData(registry,{...args,runId:null,draftVersion:2},root);
  assert.equal(manual.results.c1.status,'PASS');
  assert.doesNotMatch(manual.results.c1.summary,/Mismatch/);
  await assert.rejects(resolveDraftExportData(registry,{...args,draftVersion:1},root),/草案已更新/);
  const {results}=await resolveDraftExportData(registry,args,root);
  assert.equal(results.c1.status,'FAIL');
  assert.match(results.c1.summary,/Mismatch.*手工 PASS/s);
});

test('confirmation includes inputs, client, normalized assertions and exact request values',()=>{
  const text=[
    {action:'fill',client:'second',target:'name',value:'A B'},
    {action:'assertChecked',target:'enabled',expected:false},
    {action:'response',method:'PATCH',path:'/api',body:{items:[false,'false',null]},status:200,field:'ok',value:'false'}
  ].map(require('../delivery/export-xlsx.cjs').formatStep).join('\n');
  for(const part of ['[second]','[name]','A B','[enabled]','状态为 false','PATCH /api','"items" = [false，"false"，null]','HTTP 200','ok="false"'])
    assert.ok(text.includes(part),part);
});
