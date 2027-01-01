import React from "react";

/** Crisp cloud-with-checkmark icon indicating online backup is complete. */
export const CloudBackedUpIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
    <path d="m9.5 13.5 2 2 4-4" />
  </svg>
);

/** Clean multi-tone Google Drive triangle emblem. */
export const GoogleDriveLogo: React.FC<{ className?: string }> = ({ className = "w-5 h-5" }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M8.5 3.5h7l6.5 11.25h-7L8.5 3.5Z" fill="#FBBC04" />
    <path d="M2 14.75 8.5 3.5l3.5 6.06L5.5 20.8 2 14.75Z" fill="#34A853" />
    <path d="M5.5 20.8 9 14.75h13l-3.5 6.05h-13Z" fill="#4285F4" />
  </svg>
);

/** Clean multi-tone Google Photos pinwheel emblem. */
export const GooglePhotosLogo: React.FC<{ className?: string }> = ({ className = "w-5 h-5" }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M12 12V3.5a4.25 4.25 0 0 1 4.25 4.25c0 2.35-1.9 4.25-4.25 4.25Z" fill="#EA4335" />
    <path d="M12 12h8.5a4.25 4.25 0 0 1-4.25 4.25C13.9 16.25 12 14.35 12 12Z" fill="#4285F4" />
    <path d="M12 12v8.5a4.25 4.25 0 0 1-4.25-4.25C7.75 13.9 9.65 12 12 12Z" fill="#34A853" />
    <path d="M12 12H3.5a4.25 4.25 0 0 1 4.25-4.25C10.1 7.75 12 9.65 12 12Z" fill="#FBBC04" />
  </svg>
);
