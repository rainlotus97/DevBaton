@Component
export struct AlarmCard {
  @Prop scene: string = 'default';
  @Link selected: boolean;

  private message(): string {
    switch (this.scene) {
      case 'error': return '未能读取传感器数据，请检查连接。';
      case 'empty': return '暂时没有告警。';
      case 'loading': return '正在读取传感器数据…';
      case 'disabled': return '设备维护中，通知已暂停。';
      case 'long_text': return '一号主机冷却水出口温度连续三分钟高于设定范围，请检查循环水泵和换热器的运行状态。';
      default: return '一号主机冷却水出口温度偏高。';
    }
  }

  build() {
    Column({ space: 8 }) {
      Text('机舱告警').id('alarm.title').fontSize(20).fontWeight(FontWeight.Bold)
        .fontColor('#122c37').height(28)
      Text(this.message()).fontSize(15).fontColor(this.scene === 'error' ? '#a4352e' : '#465966')
        .layoutWeight(1)
      Row() {
        Text('设备 A01').fontSize(14).fontColor('#52717c')
        Button(this.selected ? '已关注' : '关注').id('alarm.action')
          .width(96).height(42).borderRadius(10).fontSize(14)
          .backgroundColor(this.selected ? '#d1f5e8' : '#007767')
          .fontColor(this.selected ? '#005645' : '#ffffff')
          .enabled(['selected', 'default', 'long_text'].includes(this.scene))
          .onClick(() => { this.selected = !this.selected; })
      }.justifyContent(FlexAlign.SpaceBetween).width('100%')
    }.id('alarm.card').alignItems(HorizontalAlign.Start).padding(16)
      .width(400).height(180).backgroundColor('#ffffff')
  }
}
