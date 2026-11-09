import type { ReactNode } from 'react';
import Svg, { Circle, Line, Polyline } from 'react-native-svg';

import { colors } from '../theme/tokens';

export type IconName = 'back' | 'sliders' | 'close' | 'check';

interface IconProps {
  name: IconName;
  size?: number;
  color?: string;
  strokeWidth?: number;
}

/** The mockup's line icons. Decorative: the button around an icon carries its label. */
export function Icon({ name, size = 20, color = colors.text, strokeWidth = 2 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessible={false}
    >
      {paths[name]}
    </Svg>
  );
}

const paths: Record<IconName, ReactNode> = {
  back: <Polyline points="15 5 8 12 15 19" />,
  sliders: (
    <>
      <Line x1="4" y1="7" x2="20" y2="7" />
      <Line x1="4" y1="17" x2="20" y2="17" />
      <Circle cx="9" cy="7" r="2.5" fill={colors.surface} />
      <Circle cx="15" cy="17" r="2.5" fill={colors.surface} />
    </>
  ),
  close: (
    <>
      <Line x1="6" y1="6" x2="18" y2="18" />
      <Line x1="18" y1="6" x2="6" y2="18" />
    </>
  ),
  check: <Polyline points="5 12.5 10 17 19 7.5" />,
};
