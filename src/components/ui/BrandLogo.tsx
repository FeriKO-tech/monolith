import React from 'react';

interface BrandLogoProps {
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ className = 'w-5 h-5' }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 512 512"
    fill="currentColor"
    aria-hidden="true"
    className={className}
  >
    <rect x="116" y="100" width="76" height="312" />
    <rect x="192" y="100" width="96" height="14" />
    <rect x="192" y="121" width="132" height="14" />
    <rect x="192" y="142" width="168" height="14" />
    <rect x="192" y="163" width="204" height="14" />
    <rect x="192" y="217" width="96" height="14" />
    <rect x="192" y="238" width="132" height="14" />
    <rect x="192" y="259" width="168" height="14" />
    <rect x="192" y="280" width="204" height="14" />
    <rect x="192" y="335" width="96" height="14" />
    <rect x="192" y="356" width="132" height="14" />
    <rect x="192" y="377" width="168" height="14" />
    <rect x="192" y="398" width="204" height="14" />
  </svg>
);

export default BrandLogo;
