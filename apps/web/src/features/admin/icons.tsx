const paths = {
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  sessions:
    "M20 11a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v5l3-2h10a5 5 0 0 0 5-3z M15 17h3l4 3v-6",
  messages: "M21 11a8 8 0 0 1-8 8H4l1.5-4A8 8 0 1 1 21 11z",
  costs: "M4 5h14l2 4v10H4z M4 9h16 M15 13h5v3h-5z",
  settings:
    "M9 3h6l1 3 3 1 2 4-2 2v4l-4 3-3-1-3 1-4-3v-4l-2-2 2-4 3-1z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  account:
    "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z M15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M5 19a7 7 0 0 1 14 0",
  bell: "M18 9a6 6 0 1 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8 M10 21h4",
  arrow: "M9 6l6 6-6 6",
} as const;

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
