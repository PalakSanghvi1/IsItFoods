import type { ReactNode } from 'react';
import Svg, { Circle, Line, Path, Polyline } from 'react-native-svg';

import { colors } from '../theme/tokens';

export type IconName =
  | 'back'
  | 'forward'
  | 'sliders'
  | 'close'
  | 'check'
  | 'capture'
  | 'verdict-yes'
  | 'verdict-cant-confirm'
  | 'verdict-no'
  | 'verdict-incomplete';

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
  forward: <Polyline points="9 5 16 12 9 19" />,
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
  // The mockup's shutter: a frame's corners with a line across.
  capture: (
    <>
      <Path d="M4 8V6a2 2 0 0 1 2-2h2" />
      <Path d="M16 4h2a2 2 0 0 1 2 2v2" />
      <Path d="M20 16v2a2 2 0 0 1-2 2h-2" />
      <Path d="M8 20H6a2 2 0 0 1-2-2v-2" />
      <Line x1="7" y1="12" x2="17" y2="12" />
    </>
  ),
  'verdict-yes': (
    <>
      <Circle cx="12" cy="12" r="9" />
      <Polyline points="8 12.5 11 15.5 16 9.5" />
    </>
  ),
  'verdict-cant-confirm': (
    <>
      <Circle cx="12" cy="12" r="9" />
      <Path d="M9.5 9.5a2.5 2.5 0 0 1 4.9.7c0 1.7-2.4 2.3-2.4 3.8" />
      <Line x1="12" y1="17" x2="12.01" y2="17" />
    </>
  ),
  'verdict-no': (
    <>
      <Circle cx="12" cy="12" r="9" />
      <Line x1="9" y1="9" x2="15" y2="15" />
      <Line x1="15" y1="9" x2="9" y2="15" />
    </>
  ),
  'verdict-incomplete': (
    <>
      <Circle cx="12" cy="12" r="9" />
      <Line x1="8" y1="12" x2="16" y2="12" />
    </>
  ),
};
