/** The editor mock's (s4) line icons, path for path, in the shared icon frame. */

import { Path } from "react-native-svg";

import { Line, type IconProps } from "../ui/icons";

export const ChevronDownIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="m6 9 6 6 6-6" />
  </Line>
);

export const ChevronUpIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="m6 15 6-6 6 6" />
  </Line>
);

export const ChevronLeftIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="m15 6-6 6 6 6" />
  </Line>
);

export const SpeakerIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4Z" />
    <Path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />
  </Line>
);

export const SplitIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M12 4v16" />
    <Path d="M3 9h5v6H3M21 9h-5v6h5" />
  </Line>
);

export const JoinIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M3 9h7v6H3M21 9h-7v6h7" />
    <Path d="M10 12h4" />
  </Line>
);

export const UndoIcon = (p: IconProps) => (
  <Line {...p}>
    <Path d="M9 14 4 9l5-5" />
    <Path d="M4 9h10a6 6 0 0 1 0 12h-3" />
  </Line>
);
