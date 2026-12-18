// Independent expected strings and semantic classes. These are synthetic SVG
// regression vectors rather than exports or user-approved product artwork.
const chart = '<path d="M20 45 H270 M20 90 H270 M20 135 H270" stroke="#ccc"/>' +
  '<text x="10" y="40">100</text><text x="10" y="120">20</text><text x="55" y="165">08:00</text>' +
  '<text x="113" y="165">12:00</text><text x="175" y="165">16:00</text><text x="219" y="165">20:00</text>';
const line = '<g id="trend_chart">' + chart + '<path d="M40 100 Q80 12 120 112 L176 49 L223 83" stroke="#319999" fill="none"/></g>';
const bars = '<g id="bar_chart">' + chart +
  [56,89,41,76,45,64,73,32].map((h, i) => '<rect x="' + (40 + 27*i) + '" y="' + (135-h) + '" width="14" height="' + h + '" fill="#c76"/>').join('') + '</g>';
const cases = [
  ['save', '<rect id="button_save" x="15" y="15" width="95" height="40" rx="6" fill="blue"/><text x="35" y="42" fill="white">保存</text>', ['保存'], 'button'],
  ['cancel', '<text id="btn_back" x="21" y="45">取消</text>', ['取消'], 'button'],
  ['retry', '<g id="button_retry"><rect x="24" y="18" width="128" height="48" rx="12" fill="#ffa"/><text x="43" y="52">重试</text></g>', ['重试'], 'button'],
  ['alarm', '<rect id="switch_alert" x="38" y="25" width="42" height="22" rx="11" fill="#ddd"/><circle r="10" cx="49" cy="36" fill="#fff"/><text x="95" y="40">告警</text>', ['告警'], 'switch'],
  ['disabled', '<rect id="button_disabled" width="92" height="40" rx="8" fill="#eee"/><text x="24" y="26" fill="#ccc">下一步</text>', ['下一步'], 'button'],
  ['empty', '<text x="56" y="132" fill="#888">暂无数据</text>', ['暂无数据']],
  ['loading', '<circle r="26" cx="160" cy="60" fill="none" stroke="#0fc"/><text x="134" y="134">加载中…</text>', ['加载中…']],
  ['error', '<text x="6" y="25" fill="red">网络异常</text><text x="6" y="58">错误码 409</text>', ['网络异常','错误码 409']],
  ['mixed', '<text x="12" y="50">电压<tspan fill="red">220</tspan>V</text>', ['电压220V']],
  ['nested', '<text y="60"><tspan>蓝<tspan fill="navy">色</tspan>区域</tspan></text>', ['蓝色区域']],
  ['percent', '<text x="25" y="52" transform="matrix(.85 0 0 .85 6 5)">SOC 78.0%</text>', ['SOC 78.0%']],
  ['amount', '<text y="55" font-weight="700">￥1,250.50</text>', ['￥1,250.50']],
  ['unit', '<g transform="translate(22,40)"><text y="35">压力 82 kPa</text></g>', ['压力 82 kPa']],
  ['multiline', '<text y="20"><tspan x="12" y="36">告警</tspan><tspan x="12" y="60">详情</tspan></text>', ['告警\n详情']],
  ['list', '<text x="4" y="25">温度</text><text x="4" y="54" fill="orange">压力</text><text x="4" y="86">电流</text>', ['温度','压力','电流']],
  ['selected', '<rect x="90" width="120" height="42" rx="20" fill="blue"/><text x="12" y="29">正常</text><text x="99" y="29" fill="white">异常</text>', ['正常','异常']],
  ['long', '<text x="3" y="70" font-size="10">设备编号 0000000078-A/B 请确认状态</text>', ['设备编号 0000000078-A/B 请确认状态']],
  ['gradient', '<defs><linearGradient id="p"><stop stop-color="#f00"/><stop offset="1" stop-color="#00f"/></linearGradient></defs><rect width="180" height="80" fill="url(#p)"/><text x="10" y="30" fill="white">彩色</text>', ['彩色']],
  ['shadow', '<defs><filter id="f"><feDropShadow dx="3" dy="3" stdDeviation="2"/></filter></defs><rect x="8" y="10" width="96" height="46" fill="#eee" filter="url(#f)"/><text x="16" y="41">阴影</text>', ['阴影']],
  ['mask', '<defs><mask id="mask"><rect width="100" height="100" fill="white"/></mask></defs><circle r="30" cx="94" cy="55" mask="url(#mask)"/><text x="3" y="135">遮罩</text>', ['遮罩']],
  ['reused', '<defs><rect id="tile" width="35" height="35" fill="#fea"/></defs><use href="#tile"/><use x="42" href="#tile"/><text x="2" y="90">复用</text>', ['复用']],
  ['mastergo', '<text x="6" y="26">设备 A01</text>', ['设备 A01'], null, 'mastergo'],
  ['figma', '<text x="9" y="41" font-family="Arial">Power 2.7 kW</text>', ['Power 2.7 kW'], null, 'figma'],
  ['lanhu', '<style>.title{fill:#f00}</style><text class="title" x="2" y="33">界面设置</text>', ['界面设置'], null, 'lanhu'],
  ['outline', '<path id="outlined_cn" d="M10 20H23V22H10Z M16 18H18V30H16Z M28 20H41V22H28Z M34 18H36V30H34Z M46 18H48V30H46Z M53 19H56V29H53Z M63 20H65V32H63Z"/>', [], 'outline'],
  ['trend', line, ['08:00','12:00','16:00','20:00'], 'line_area'],
  ['bars', bars, ['100','20'], 'bar_or_stacked_bar'],
  ['gauge', '<path id="gauge" d="M30 135A95 95 0 0 1 220 135" stroke="green" fill="none"/><text x="92" y="107">6.8 A</text>', ['6.8 A'], 'gauge'],
  ['diagram', '<rect id="pump_schematic" width="145" height="86" fill="#acd"/><text x="27" y="40">泵站 03</text>', ['泵站 03'], 'schematic'],
  ['topology', '<path id="topology" d="M26 60 L80 32 L140 86 L224 25" fill="none" stroke="blue"/><text x="22" y="98">主干</text>', ['主干'], 'topology']
];

module.exports = cases.map(([name, body, texts, role, source]) => ({
  name, texts, role, source, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"' +
    (source ? ' id="' + source + '"' : '') + '>' + body + '</svg>'
}));
