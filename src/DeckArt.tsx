import React from 'react';

const ink = '#211e19';
const red = '#cc3326';
const gold = '#f6ae28';
const paper = '#fff9e9';

export const Logo = () => (
  <svg className="wordmark" viewBox="0 0 474 157" aria-label="Cabo" role="img">
    <defs>
      <g id="letters" stroke={ink} strokeWidth="4" strokeLinejoin="round" fillRule="evenodd">
        <path d="M95 26 94 16l22-2 2 47-24 4C89 49 83 42 71 44 53 46 49 62 51 83c2 24 11 34 26 32 14-2 20-12 21-26l26-3c2 27-12 51-48 56C36 148 11 128 7 89 3 51 24 25 62 19c12-2 24 0 33 7Z"/>
        <path d="m159 12 60-5 37 94 11 1 1 22-70 3-1-22 12-2-4-13-37 2-3 14 13-1 2 23-55 5-1-23 11-2 23-74-11 1-1-22Zm26 25-11 34 24-1Z"/>
        <path d="M246 6c25 0 49 0 75 2 29 2 41 12 40 31-1 15-12 23-24 25 17 4 27 14 26 31-1 24-19 35-48 33l-73-4 1-22 12-1 3-72-12-1Zm52 23-1 25 9 1c10 0 15-5 15-13 1-9-4-12-13-13Zm-2 45-1 30 11 1c10 0 16-5 16-15 1-10-5-15-15-15Z"/>
        <path d="M420 18c-36-5-60 13-65 52-6 39 12 65 48 70 37 6 61-13 66-52 5-38-11-64-49-70Zm-3 24c14 2 15 16 12 40-4 25-9 37-22 35-14-2-16-16-12-41 3-24 8-36 22-34Z"/>
      </g>
    </defs>
    <use href="#letters" fill={ink} transform="translate(-2 7)"/>
    <use href="#letters" fill={red}/>
  </svg>
);

// Two mirrored halves, like a printed court card.
function King() {
  return (
    <svg className="face-art" viewBox="0 0 200 288" aria-hidden="true">
      <defs>
        <g id="court" fill={paper} stroke={ink} strokeWidth="3.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 144V77l46-26 49 29 36-17 65 34v47Z" fill={gold}/>
          <path d="M2 144V97l46-29 70 56 40-46 40 29v37Z" fill={red}/>
          <path d="m2 144 40-31 41 31m60 0 35-28 20 15" fill={ink}/>
          <path d="m2 105 39-25 90 64H99L40 101 2 124Z" fill={paper}/>
          <path d="m15 107 6-7 9-1-5 8zm34-12 9 1 5 8-9-1zm23 17 9 1 4 7-9-1zm22 16 9 1 5 8-9-1Z" fill={red} stroke="none"/>
          <path d="M8 143 34 15l8-11 5 14-18 125Z" fill={paper}/>
          <path d="m21 130 20-104M8 83l36 6-2 10-36-6Z" fill={gold}/>
          <path d="M48 39q-12 3-8 17-6 14 5 20-2 14 19 17l18-19 55-3 21 17q21-3 11-17 12-12-1-21 2-13-16-17Z" fill={ink}/>
          <path d="M61 34q-4 13 2 24l-7 8 10 5 6 16 18 12 19-9 28-35 4-20Z"/>
          <path d="M107 43q13 18 1 27l-5 6 14 13 20-13 8-22-7-16Z" fill={ink}/>
          <path d="M98 54q1-8-10-5m-14 2q-6-4-10 1M83 51l-6 13 7 1m7-10 5 1m-25-1 2 2"/>
          <path d="M92 69c8 6 15 7 21 0q-4 14-17 11l-13-6q-23 15-30-4c13 9 20-9 30-1 3-2 6-2 9 0Z" fill={ink}/>
          <path d="M66 78q8 11 19 5 14 8 27-7l20-22 9 14q-7 34-37 50l-6 13-10-14Q66 106 66 78Z" fill={ink}/>
          <path d="M79 93q3 12 12 17m25-24q-3 11-15 19m27-25q-6 18-19 26m-20-13 8-2m39-47q2 15 16 18m-4-16q0 6 8 8m-26 16q16 6 25 3" fill="none" stroke={paper} strokeWidth="2"/>
          <path d="M55 42 44 9l26 13L83 3l20 17L123 3l12 19 25-13-12 33Z" fill={gold}/>
          <path d="M53 32q49-5 98 0l-3 11q-45-5-92 0Z" fill={red}/>
          <path d="m102 28 7 7-7 7-7-7Z" fill={paper}/>
          {[45,83,123,159].map((x) => <circle key={x} cx={x} cy={x === 45 || x === 159 ? 9 : 5} r="4" fill={gold}/>)}
          <path d="M172 144V65m-12 61 12-17 13 17-13 15Z" fill={gold}/>
          <path d="M172 84c-37-25-11-42 0-28 12-14 36 4 0 28Z" fill={red}/>
          <path d="M163 92h19v10h-19Z" fill={gold}/>
          <path d="M31 134c8-10 13-23 6-30l-17-5q-7 0-5 7-6 2-3 8-6 4-2 9-5 5 1 10l11 5Z"/>
          <path d="m15 106 13 4m-16 4 13 4m-15 5 12 4M49 120l10 10-10 10-10-10Z" fill={gold}/>
          <path d="M141 104l10 8-10 10-10-10Z" fill={paper}/>
        </g>
      </defs>
      <use href="#court"/>
      <use href="#court" transform="rotate(180 100 144)"/>
      <path d="M2 144h196" stroke={ink} strokeWidth="4"/>
    </svg>
  );
}

function Ace() {
  return (
    <svg className="face-art" viewBox="0 0 200 288" aria-hidden="true">
      <g stroke={ink} strokeWidth="3" strokeLinecap="round">
        {Array.from({length: 32}, (_, i) => <path key={i} transform={`rotate(${11.25*i} 100 144)`} d={`M100 54v-${i%2 ? 4 : 10}`}/>)}
      </g>
      <path fill={ink} d="M100 57c-21 37-82 54-82 99 0 40 51 53 76 22-3 20-11 33-30 42h72c-19-9-27-22-30-42 25 31 76 18 76-22 0-45-61-62-82-99Z"/>
      <g fill={paper} transform="rotate(8 100 144)">
        {[82,118].map(x=><g key={x}>
          <ellipse cx={x} cy="133" rx="15" ry="23"/>
          <ellipse cx={x-5} cy="135" rx="9" ry="16" fill={ink}/>
          <path d={`M${x-14} 125l8 6-9 3`}/>
        </g>)}
        <path d="M66 160q32 40 67-3m-72 8 8-9m59-2 10 8" fill="none" stroke={paper} strokeWidth="4" strokeLinecap="round"/>
      </g>
      <g fill={red}>
        <ellipse cx="55" cy="148" rx="11" ry="6" transform="rotate(-18 55 148)"/>
        <ellipse cx="143" cy="159" rx="11" ry="6" transform="rotate(22 143 159)"/>
      </g>
    </svg>
  );
}

function PosterCard({ rank, suit }: { rank: string; suit: string }) {
  return <div className={`poster-card ${suit === '♥' || suit === '♦' ? 'red' : ''}`}>
    <span>{rank}<b>{suit}</b></span>
    {rank === 'K' ? <King/> : rank === 'A' ? <Ace/> : <i>{suit}</i>}
    <span>{rank}<b>{suit}</b></span>
  </div>;
}

export function TableArt() {
  return (
    <div className="table-art" aria-hidden="true">
      <div className="fan fan-left">
        <div className="poster-card patterned"/>
        <PosterCard rank="7" suit="♣"/>
        <PosterCard rank="K" suit="♥"/>
      </div>
      <div className="fan fan-right">
        <div className="poster-card patterned"/>
        <PosterCard rank="8" suit="♦"/>
        <PosterCard rank="A" suit="♠"/>
      </div>
      {['nw','sw','ne','se'].map((corner)=>
        <svg key={corner} className={`burst ${corner}`} viewBox="0 0 100 80">
          <path d="M37 3Q35 36 11 40q25 1 28 35 2-33 26-36Q42 37 37 3Z"/>
          <path d="M80 2q-1 16-13 19 12 1 14 17 1-15 13-18Q82 18 80 2Z"/>
        </svg>)}
      <svg className="flourish left" viewBox="0 0 158 90" fill="none">
        <path d="M2 45c26-38 80-29 81 4 1 31-42 21-22-2s53-32 93 4"/>
      </svg>
      <svg className="flourish right" viewBox="0 0 158 90" fill="none">
        <path d="M2 45c26-38 80-29 81 4 1 31-42 21-22-2s53-32 93 4"/>
      </svg>
    </div>
  );
}
