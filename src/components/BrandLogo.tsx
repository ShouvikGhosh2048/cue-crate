interface BrandLogoProps {
  asButton?: boolean;
  onClick?: () => void;
}

export function BrandMark({ className = 'h-[30px] w-[30px]' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Vintage Hi-Fi receiver chassis */}
      <rect
        x="1.5"
        y="4"
        width="29"
        height="24"
        rx="5"
        fill="var(--logo-body)"
        stroke="var(--logo-stroke)"
        strokeWidth="1.5"
      />
      {/* Smoked-glass VU meter window */}
      <rect x="4.5" y="7" width="23" height="10.5" rx="2" fill="#120E0B" />
      <rect x="7" y="12.5" width="3" height="3.5" rx="0.7" fill="#7EB587" />
      <rect x="11.5" y="9.2" width="3" height="6.8" rx="0.7" fill="#7EB587" />
      <rect x="16" y="10.6" width="3" height="5.4" rx="0.7" fill="#E89F34" />
      <rect
        x="20.5"
        y="8.5"
        width="3"
        height="7.5"
        rx="0.7"
        fill="#E89F34"
        fillOpacity="0.45"
      />
      {/* Dual rotary knobs + level slider */}
      <circle
        cx="9"
        cy="22.5"
        r="2.2"
        fill="var(--logo-dial-left)"
        fillOpacity="0.88"
      />
      <circle cx="23" cy="22.5" r="2.2" fill="#E29424" />
      <rect x="13.5" y="21.5" width="5" height="2" rx="1" fill="var(--logo-bar)" />
    </svg>
  );
}

export function BrandLogo({ asButton = false, onClick }: BrandLogoProps) {
  const inner = (
    <>
      <BrandMark className="h-[30px] w-[30px] shrink-0 transition-transform duration-150 group-hover:-translate-y-[1px]" />
      <span className="font-display text-[20px] font-extrabold leading-none tracking-[-0.025em] text-[var(--vinyl-ink)]">
        CueCrate
      </span>
    </>
  );

  if (asButton) {
    return (
      <button
        type="button"
        onClick={onClick}
        title="Return to home"
        className="group inline-flex items-center gap-2.5 rounded-md py-0.5 pr-1 text-left"
      >
        {inner}
      </button>
    );
  }

  return <div className="inline-flex items-center gap-2.5">{inner}</div>;
}
