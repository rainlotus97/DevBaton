import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/device-welcome.css';

type Choice = { selected: string | null; available: string[] };
type Props = {
  detect: (signal: AbortSignal) => Promise<Choice>;
  start: (selected: string | null) => void;
};
const names: Record<string, string> = {codex: 'Codex', agy: 'AGY', claude: 'Claude', harness: 'Harness'};

function DeviceWelcome({detect, start}: Props) {
  const en = document.documentElement.lang === 'en';
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<Choice | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let live = true;
    detect(controller.signal).then(value => {
      if (live) setResult(value);
    }, () => {
      if (live) setResult({selected: null, available: []});
    }).finally(() => clearTimeout(timer));
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [attempt, detect]);
  const engine = result?.selected;
  const other = result?.available.filter(key => key !== engine).map(key => names[key]) || [];
  const state = !result ? 'checking' : engine ? 'connected' : 'local';
  return <div className="dv-welcome" data-state={state} data-testid="device.welcome">
    <div className="dv-center">
      <div className="dv-brand">
        <svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="11" fill="#18213a"/>
          <g strokeLinecap="round" strokeWidth="6.2" fill="none">
            <path d="M8.5 21 16 28.5" stroke="#ffcb52"/><path d="M20 24.5 32 10.5" stroke="#fff"/>
            <path d="M13 15 17.5 10" stroke="#ffcb52" strokeWidth="5"/>
          </g>
        </svg>DevBaton
      </div>
      <ol className="dv-progress" aria-label={en ? 'Setup progress' : '首次使用进度'}>
        <li aria-current={!result ? 'step' : undefined}><span>{result ? '✓' : '1'}</span>{en ? 'Check device' : '设备检测'}</li>
        <li aria-current={result ? 'step' : undefined}><span>2</span>{en ? 'Get started' : '开始使用'}</li>
      </ol>
      <div className="dv-body" aria-live="polite">
        <h1 tabIndex={-1} ref={heading}>{!result ? (en ? 'Checking this Mac or PC' : '正在检测这台设备')
          : engine ? (en ? names[engine] + ' is ready' : names[engine] + ' 已就绪')
          : (en ? 'Start locally' : '先在本地开始')}</h1>
        <p>{!result ? (en ? 'Looking for available agents. You can continue now.' : '正在查找可用的 Agent，你也可以直接进入工作区。')
          : engine ? (en ? 'Your existing sign-in will be used for new conversations.' : '新会话会沿用现有登录状态，随时可以更换模型。')
          : (en ? 'You can organize a project now and connect an agent in Settings later.' : '暂未发现可用的 Agent。可以先整理项目，稍后在设置中接入。')}</p>
        <div className="dv-device" data-testid="device.runner">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="2.5" y="4" width="19" height="14" rx="3"/><path d="M8 21h8M12 18v3M7 9l2 2-2 2M12 13h4"/>
          </svg>
          <span>{!result ? (en ? 'Looking for agents…' : '检测本机执行器…')
            : engine ? names[engine] : (en ? 'Local workspace' : '本地工作区')}</span>
          {other.length > 0 && <small>{(en ? 'Also available · ' : '还可使用 · ') + other.join('、')}</small>}
          {engine && <b>{en ? 'Default' : '默认'}</b>}
          {result && !engine && <button type="button" onClick={() => { setResult(null); retry(n => n + 1); }}>
            {en ? 'Check again' : '重新检测'}</button>}
        </div>
      </div>
      <button className="dv-start" type="button" data-testid="device.start" onClick={() => start(engine || null)}>
        {en ? 'Get started' : '开始使用'}
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 10h14m-6-6 6 6-6 6"/>
        </svg>
      </button>
    </div>
  </div>;
}

export function showDeviceWelcome(host: HTMLElement, {detect, start}: Props) {
  const root = createRoot(host);
  host.hidden = false;
  root.render(<DeviceWelcome detect={detect} start={engine => {
    root.unmount();
    host.hidden = true;
    start(engine);
  }}/>);
}
