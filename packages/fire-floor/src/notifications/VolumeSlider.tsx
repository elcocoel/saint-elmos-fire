import { RangeSlider } from '@elmo/ui/RangeSlider';

export function VolumeSlider(props: { value: number; disabled: boolean; change: (value: number) => void; commit: () => void }) {
  return <RangeSlider {...props} label="Sound volume" valueText={props.value + '%'} />;
}
