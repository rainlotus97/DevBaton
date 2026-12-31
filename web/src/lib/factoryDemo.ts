import type { FactoryItem, Lane } from './factory';
import { bi } from './i18n';

// An isolated storyboard. Each example has a specific test and two views of the same UI.
export const demoActors = ['Atlas','Ember','Mochi','Sunny','Nova'];
export const demoInterval = 1550;
const scenarios = () => [
  ['ScrollList',bi('保留列表滚动位置','Keep scroll position'),bi('返回列表定位到上次阅读处','Return to last read item'),'01 / 48','24 / 48'],
  ['Avatar',bi('头像缩放清晰度','Avatar sharpness'),bi('使用高分辨率头像','Use high resolution avatar'),'32 px','96 px'],
  ['Import',bi('批量导入校验','Validate imports'),bi('过滤重复的三条记录','Skip three duplicates'),'13 / 10','10 / 10'],
  ['Theme',bi('深色模式对比度','Dark mode contrast'),bi('深色文本对比度达到 4.5','Contrast of at least 4.5'),'2.1 : 1','5.6 : 1'],
  ['Draft',bi('离线草稿恢复','Restore drafts'),bi('恢复两份未上传草稿','Recover two pending drafts'),'0 / 2','2 / 2'],
  ['Hotkey',bi('快捷键冲突','Shortcut conflict'),bi('分离查找与快速打开','Separate find and quick open'),'⌘ K','⌘ F'],
  ['Sidebar',bi('修复侧栏闪动','Fix sidebar flicker'),bi('切页时保留展开宽度','Keep width on page change'),'0 px','240 px'],
  ['Save',bi('并发保存保护','Guard concurrent saves'),bi('同一版本只提交一次','Submit only once'),'× 2','× 1'],
  ['TagFilter',bi('标签筛选状态','Keep tag filters'),bi('刷新保留当前标签','Preserve the selected tag'),bi('全部','All'),bi('收藏','Saved')],
  ['EmptyList',bi('空列表引导','Empty list hints'),bi('空列表提供新建入口','Offer create on empty lists'),'—',bi('＋ 新建','＋ New')],
  ['Sync',bi('设备重连后同步','Sync after reconnect'),bi('重连后传完三条记录','Sync three pending records'),'1 / 3','3 / 3'],
  ['Focus',bi('更新按钮焦点','Button focus'),bi('键盘聚焦时显示描边','Outline keyboard focus'),'0 px','2 px'],
  ['Search',bi('搜索结果高亮','Search highlights'),bi('标记五处命中词','Highlight five matches'),'0 / 5','5 / 5'],
  ['Unread',bi('消息未读计数','Unread badges'),bi('已读后清空角标','Clear badge after reading'),'12','0'],
  ['Alert',bi('告警偏好回读','Reload alarm settings'),bi('重启保留静音设置','Keep mute on restart'),'ON','OFF'],
  ['Menu',bi('修复菜单越界','Fix menu overflow'),bi('菜单不超出侧栏宽度','Fit menu within sidebar'),'320 px','240 px']
];

export function demoScenario(card: FactoryItem) {
  const samples=scenarios();
  const index=Number(card.id.slice(2)) % samples.length;
  const [component,title,expectation,before,after]=samples[index];
  if (title!==card.title) return {
    component:'Brief',expectation:card.title,before:bi('待梳理','Pending'),after:bi('已拆解','Planned')
  };
  return {component,expectation,before,after};
}

// Four beats per arrival. The staggered boundaries move one card at a time.
export function demoItems(tick: number, added: string, cleared: Set<string>): FactoryItem[] {
  const samples=scenarios();
  return Array.from({length:15},(_,index)=>{
    const age=index*4 + tick%4;
    const seq=6100 + Math.floor(tick/4) - index;
    const id='D-'+seq;
    const lane:Lane=age>=44 || cleared.has(id)?'end':age>=33?'attention':age>=22?'verify':age>=11?'build':'plan';
    const role=lane==='plan'?0:lane==='build'?1:lane==='verify'?(age<28?2:3):4;
    const label=[
      age<6?bi('整理需求','Planning'):bi('拆分用例','Planning tests'),
      age<14?bi('复现问题','Reproducing'):age<20?bi('编写补丁','Writing patch'):bi('提交改动','Submitting'),
      age<25?bi('重放操作','Replaying steps'):bi('对照界面','Checking UI'),
      age<31?bi('检查变更','Reviewing diff'):bi('复核用例','Reviewing tests'),
      lane==='end'?bi('模拟完成','Demo complete'):bi('等待确认','Waiting')
    ][role];
    const progress=lane==='build'||lane==='verify'?Math.round((age%11+1)*100/11):undefined;
    // The verification lane spans six test beats followed by five review beats.
    const stageProgress=role===2?(age-21)/6:role===3?(age-27)/5:(progress??0)/100;
    return {id,key:id,kind:'run',title:seq===6100 && added ? added : samples[seq%samples.length][1],
      role,label,lane,checkOnly:seq%3===1,progress,stageProgress};
  });
}
