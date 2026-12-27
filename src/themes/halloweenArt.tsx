import React from 'react';

type P = { className?: string };
const Svg: React.FC<P & { box: string; children: React.ReactNode }> = ({ box, className, children }) => <svg viewBox={box} className={className} aria-hidden="true">{children}</svg>;

export const Pumpkin: React.FC<P> = ({ className }) => (
  <Svg box="0 0 100 84" className={className}>
    <ellipse cx="50" cy="79" rx="42" ry="4" fill="#000" opacity=".3" />
    <path d="M47 18C46 10 50 4 58 2L62 8C56 10 55 14 56 19Z" fill="#4f7a2a" />
    <ellipse cx="50" cy="48" rx="44" ry="31" fill="#c9500c" />
    <ellipse cx="27" cy="48" rx="19" ry="30" fill="#e8690f" /><ellipse cx="73" cy="48" rx="19" ry="30" fill="#e8690f" /><ellipse cx="50" cy="48" rx="20" ry="32" fill="#ff8420" />
    <g className="sc-glow" fill="#ffe25a"><path d="M24 42L34 28 43 42Z" /><path d="M57 42L66 28 76 42Z" /><path d="M46 51L50 44 54 51Z" /><path d="M18 54L30 58 34 54 40 60 46 56 52 61 58 56 64 60 68 54 72 58 82 54C78 70 64 75 50 75S22 70 18 54Z" /></g>
  </Svg>
);

export const HauntedHouse: React.FC<P> = ({ className }) => (
  <Svg box="0 0 170 104" className={className}>
    <path d="M22 104V58H60V34H104V58H146V104Z" fill="#1c1029" />
    <path d="M14 60L40 34 66 60ZM54 38L82 4 110 38ZM98 60L124 30 152 60Z" fill="#0f0818" />
    <path d="M81 6V-2M124 32V22M124 24H132" stroke="#0f0818" strokeWidth="2.500" />
    <path d="M118 104V72" stroke="#0f0818" strokeWidth="2" opacity=".6" />
    <g className="sc-glow" fill="#ffc83d"><path d="M75 60V48C75 42 89 42 89 48V60Z" /><path d="M32 80V70C32 65 46 65 46 70V80Z" /><path d="M118 80V68C118 63 132 63 132 68V80Z" /><circle cx="82" cy="28" r="5" /></g>
    <path d="M82 43V60M75 52H89M39 66V80M32 74H46M125 64V80M118 73H132M82 23V33M77 28H87" stroke="#1c1029" strokeWidth="1.800" />
    <path d="M72 104V84C72 74 92 74 92 84V104Z" fill="#5a2a12" /><circle cx="88" cy="92" r="1.600" fill="#ffc83d" />
    <path d="M0 104V86L4 81 8 86V104M12 104V86L16 81 20 86V104M150 104V86L154 81 158 86V104M162 104V86L166 81 170 86V104M0 92H22M148 92H170" fill="#0f0818" stroke="#0f0818" strokeWidth="2" />
  </Svg>
);

export const Ghost: React.FC<P> = ({ className }) => (
  <Svg box="0 0 64 78" className={className}>
    <path d="M32 3C15 3 9 18 9 34L7 72 16 65 24 74 32 66 40 74 48 65 57 72 55 34C55 18 49 3 32 3Z" fill="#f7f4ff" />
    <path d="M32 3C49 3 55 18 55 34L57 72 48 65 40 74 34 68C46 50 46 18 32 3Z" fill="#d6cdf0" />
    <ellipse cx="24" cy="28" rx="4" ry="6" fill="#231534" /><ellipse cx="40" cy="28" rx="4" ry="6" fill="#231534" /><ellipse cx="32" cy="42" rx="5" ry="6.500" fill="#231534" />
    <path d="M10 38C4 38 1 43 2 48 6 48 10 47 13 44ZM54 38C60 38 63 43 62 48 58 48 54 47 51 44Z" fill="#f7f4ff" />
  </Svg>
);

export const Bat: React.FC<P> = ({ className }) => (
  <Svg box="0 0 64 34" className={className}><path d="M32 12L28 4 27 11C22 6 12 3 2 6 9 11 10 17 9 24 14 20 19 21 22 26 25 23 29 24 32 31 35 24 39 23 42 26 45 21 50 20 55 24 54 17 55 11 62 6 52 3 42 6 37 11L36 4Z" fill="#150b20" /><circle cx="29.500" cy="13.500" r="1.200" fill="#ff8420" /><circle cx="34.500" cy="13.500" r="1.200" fill="#ff8420" /></Svg>
);

export const DeadTree: React.FC<P> = ({ className }) => (
  <Svg box="0 0 120 108" className={className}>
    <g fill="none" stroke="#150b20" strokeLinecap="round"><path d="M52 108C58 84 54 66 58 44" strokeWidth="13" /><path d="M56 62C46 48 30 46 16 30" strokeWidth="6" /><path d="M58 50C62 34 76 28 98 22" strokeWidth="6" /><path d="M58 46C56 32 50 20 54 6" strokeWidth="5" /><path d="M32 45C28 36 28 28 32 18M80 28C86 18 88 12 86 5M22 36C14 36 8 38 3 44M88 25C98 28 106 34 112 42M53 22C46 16 42 12 41 4" strokeWidth="3" /></g>
    <path d="M92 28V44" stroke="#8d7aa8" strokeWidth="1" /><circle cx="92" cy="48" r="4.500" fill="#150b20" /><path d="M86 44L98 52M98 44L86 52M85 48H99" stroke="#150b20" strokeWidth="1.200" />
  </Svg>
);

export const Web: React.FC<P> = ({ className }) => (
  <Svg box="0 0 90 70" className={className}><g fill="none" stroke="#cbbbe6" strokeWidth="1.300" opacity=".75"><path d="M0 0L84 14M0 0L68 44M0 0L36 64M0 0L6 68" /><path d="M26 4C24 10 23 13 21 14 17 16 14 18 12 20 8 20 5 20 2 21M48 8C44 17 42 22 38 25 31 28 26 32 21 37 14 37 9 38 4 40M70 12C64 24 60 31 55 36 46 40 38 46 30 54 20 54 12 55 5 58" /></g></Svg>
);
