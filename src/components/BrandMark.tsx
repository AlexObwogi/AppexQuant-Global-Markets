import React from 'react';

export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg
        width="28"
        height="28"
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect width="32" height="32" rx="7" className="fill-[#111827] dark:fill-[#1A2029]" />
        <rect x="0.5" y="0.5" width="31" height="31" rx="6.5" stroke="#00B894" strokeOpacity="0.45" />
        <path
          d="M16 6.5C10.7533 6.5 6.5 10.7533 6.5 16C6.5 21.2467 10.7533 25.5 16 25.5C18.312 25.5 20.4312 24.6742 22.0789 23.3017L24.5 25.7228L26.2678 23.955L23.7512 21.4384C24.8535 19.8981 25.5 18.0249 25.5 16C25.5 10.7533 21.2467 6.5 16 6.5ZM16 22.75C12.2721 22.75 9.25 19.7279 9.25 16C9.25 12.2721 12.2721 9.25 16 9.25C19.7279 9.25 22.75 12.2721 22.75 16C22.75 17.5082 22.255 18.9008 21.4184 20.0241L18.4 17.0057L16.6322 18.7735L19.6542 21.7955C18.5917 22.4041 17.339 22.75 16 22.75Z"
          fill="#00B894"
        />
      </svg>
      {!compact && (
        <span className="font-bold tracking-tight text-lg text-[#111827] dark:text-[#F5F7FA]">
          QUANTIS
        </span>
      )}
    </span>
  );
}
