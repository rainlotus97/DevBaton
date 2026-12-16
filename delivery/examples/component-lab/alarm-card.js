export function alarmCard(state) {
  const root = document.createElement('article');
  root.dataset.testid = 'alarm.card';
  root.dataset.visualState = state;
  const title = document.createElement('h1');
  title.dataset.testid = 'alarm.title';
  title.textContent = '机舱告警';
  const details = document.createElement('p');
  details.textContent = ({
    error: '未能读取传感器数据，请检查连接。',
    empty: '暂时没有告警。',
    loading: '正在读取传感器数据…',
    disabled: '设备维护中，通知已暂停。',
    long_text: '一号主机冷却水出口温度连续三分钟高于设定范围，请检查循环水泵和换热器的运行状态。'
  })[state] ?? '一号主机冷却水出口温度偏高。';
  const footer = document.createElement('footer');
  const button = document.createElement('button');
  button.dataset.testid = 'alarm.action';
  button.disabled = ['disabled', 'loading', 'empty', 'error'].includes(state);
  function select(selected) {
    button.setAttribute('aria-pressed', String(selected));
    button.textContent = selected ? '已关注' : '关注';
  }
  select(state === 'selected');
  button.onclick = () => select(button.getAttribute('aria-pressed') !== 'true');
  footer.append('设备 A01', button);
  root.append(title, details, footer);
  return root;
}
