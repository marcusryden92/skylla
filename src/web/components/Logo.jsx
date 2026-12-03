// The skylla mark; the titlebar and the start screen draw it at different line weights.
export function Logo({ strokeWidth, className }) {
  return (
    <svg className={className} viewBox="0 0 1000 1000" fill="none" aria-hidden="true">
      <circle cx="500" cy="500" r="500" fill="#161616" />
      <path d="M498.255 499.564C498.546 458.711 560.127 377.004 802.382 377.004" strokeWidth={strokeWidth} stroke="#6E6E6E" />
      <path d="M498.255 499.564C498.691 426.581 560.547 289.808 803.5 289.808" strokeWidth={strokeWidth} stroke="#919191" />
      <path d="M804.127 196C804.127 196 498.255 196 498.255 500.436C498.255 804.872 195 804 195 804" strokeWidth={strokeWidth} stroke="#F4F4F4" />
    </svg>
  );
}
