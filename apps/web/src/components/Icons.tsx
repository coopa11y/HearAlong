import type { SVGProps } from "react";

const defaults: SVGProps<SVGSVGElement> = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
};

export function HeadphonesIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...defaults} {...props}>
      <path d="M4 14a8 8 0 0 1 16 0" />
      <path d="M4 14v5a2 2 0 0 0 2 2h2v-8H6a2 2 0 0 0-2 2ZM20 14v5a2 2 0 0 1-2 2h-2v-8h2a2 2 0 0 1 2 2Z" />
    </svg>
  );
}

export function NotificationIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...defaults} {...props}>
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
      <path d="M10 21h4" />
    </svg>
  );
}

export function PersonIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...defaults} {...props}>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M4.5 21v-1a7.5 7.5 0 0 1 15 0v1" />
    </svg>
  );
}

export function PauseIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...defaults} {...props}>
      <path d="M8 5v14M16 5v14" />
    </svg>
  );
}

export function PlayIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...defaults} {...props} fill="currentColor" stroke="none">
      <path d="m8 5 11 7-11 7Z" />
    </svg>
  );
}
