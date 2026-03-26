import React from "react";

type BoxProps = React.HTMLAttributes<HTMLDivElement> & {
  sx?: React.CSSProperties;
};

export default function Box({ sx, style, ...rest }: BoxProps) {
  return <div style={{ ...sx, ...style }} {...rest} />;
}
