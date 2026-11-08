import { Text, type TextProps } from 'react-native';

import { colors, textStyles, type TextVariant } from '../theme/tokens';

export interface AppTextProps extends TextProps {
  variant?: TextVariant;
  color?: string;
}

/** Text in one of the type scale's styles. Use this rather than `Text`, so every screen uses the app's fonts. */
export function AppText({ variant = 'body', color = colors.text, style, ...props }: AppTextProps) {
  return <Text {...props} style={[textStyles[variant], { color }, style]} />;
}
