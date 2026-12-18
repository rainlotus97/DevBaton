import { AlarmCard } from './AlarmCard';

@Entry
@Component
struct ComponentLab {
  @State private scene: string = 'default';
  @State private selected: boolean = false;
  @State private factor: number = 1;
  private scenes: string[] = ['default', 'selected', 'disabled', 'loading', 'empty', 'error', 'long_text'];

  build() {
    Column({ space: 12 }) {
      Stack({ alignContent: Alignment.TopStart }) {
        Stack() {
          AlarmCard({ scene: this.scene, selected: $selected })
        }.width(400).height(180)
          .scale({ x: this.factor, y: this.factor, centerX: 0, centerY: 0 })
      }.id('visual.' + this.scene).width('100%').height(180 * this.factor)
        .onAreaChange((_, area) => { this.factor = Math.min(1, Number(area.width) / 400); })
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(this.scenes, (item: string) => {
          Button(item).id('state.' + item).margin(3).fontSize(14)
            .onClick(() => {
              this.scene = item;
              this.selected = item === 'selected';
            })
        })
      }.width('100%')
    }.alignItems(HorizontalAlign.Start).width('100%')
  }
}
