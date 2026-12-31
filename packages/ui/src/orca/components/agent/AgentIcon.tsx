// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/lib/agent-catalog.tsx (AgentIcon: which mark each agent gets, and the letter fallback)
//   src/renderer/src/components/status-bar/icons.tsx (ClaudeIcon, OpenAIIcon for Codex)
//   src/renderer/src/lib/agent-icon-glyphs.tsx (OpenCodeIcon, OmpIcon, AgentLetterIcon)
//   src/shared/agent-icons/*.png (the bundled favicons: Antigravity, Gemini, Hermes, Cursor, Kimi)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md). The marks themselves
// belong to their makers; Orca bundles them to name the agent, and so does this.
// GooseIcon is goose's own: aaif-goose/goose v1.64.0, documentation/static/img/goose.svg, Apache-2.0,
// Copyright 2024 Block, Inc. (THIRD-PARTY-NOTICES.md); its path unchanged, in currentColor as in goose's app.
// NodIcon is Nod's own: n8n-io/nod nod-v0.11.3, docs/src/assets/landing/nod-mark.svg, Apache-2.0, Copyright 2026 n8n GmbH
// (THIRD-PARTY-NOTICES.md); its shapes unchanged, the ring in currentColor, as its makers draw it dark on light and light on dark.
// PiIcon is Pi's own (pi.dev/favicon.svg), as Orca ships it (agent-icon-glyphs.tsx): its paths unchanged, a closer viewBox.
// GrokIcon is Grok's own: https://grok.com/grok-marketing-site/favicon.svg (the same file is docs.grok.com's icon), read
// 26 December 2026: its two shapes unchanged, in currentColor in place of its black tile. It is the mark of Grok the model
// and of the Grok account, never of the app Grok Build (CURSOR_CUBE below says why).
// Changes: only the agents Fire's chats run, with Orca's letter mark for any
// other; the favicons load through `new URL(…, import.meta.url)` (Vite bundles them, and node tests read the
// path); no Google favicon service (nothing leaves the machine); `cn` dropped.
import { useId } from 'react';

export type AgentIconProps = { agent: string | null | undefined; size?: number; className?: string };

function ClaudeIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg className={className} height={size} width={size} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path
        d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
        fill="#D97757"
        fillRule="nonzero"
      />
    </svg>
  );
}

function OpenAIIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg className={className} fill="currentColor" fillRule="evenodd" height={size} width={size} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.060c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.950-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.900c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />
    </svg>
  );
}

function OpenCodeIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" className={className}>
      <path d="M320 224V352H192V224H320Z" fill="currentColor" fillOpacity="0.28" />
      <path fillRule="evenodd" clipRule="evenodd" d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z" fill="currentColor" />
    </svg>
  );
}

function GooseIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg className={className} fill="currentColor" height={size} width={size} viewBox="0 0 45 45" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M43.2098 39.2492L39.8118 36.4522C37.9646 34.9318 36.3923 33.1051 35.1631 31.0529C33.4647 28.2172 31.1178 25.8243 28.3164 24.071L26.9482 23.2744C26.4794 22.9485 26.1525 22.4405 26.106 21.8675C26.0762 21.4981 26.1647 21.1678 26.3712 20.8771C27.0837 19.873 30.9617 15.6995 31.6365 15.1411C32.5056 14.4228 33.4739 13.8253 34.3724 13.1412C34.5001 13.0438 34.6283 12.9469 34.7545 12.8481C34.7589 12.8437 34.7653 12.8403 34.7692 12.8363C35.0574 12.6088 35.3295 12.3671 35.5458 12.0803C36.5993 10.8604 36.5783 9.82938 36.5783 9.82938C36.5783 9.82938 36.5793 9.8284 36.5798 9.82791C36.4677 9.5534 36.0645 8.69902 35.2449 8.29825C35.9696 8.28406 36.7872 8.55564 37.1582 8.91873C37.6039 8.21947 37.8922 7.76585 38.3404 7.00347C38.4471 6.82241 38.5038 6.48771 38.2998 6.30029C38.2998 6.30029 38.2988 6.30029 38.2978 6.30029C38.2978 6.30029 38.2978 6.29931 38.2978 6.29833C38.2939 6.29442 38.289 6.29148 38.2851 6.28757C38.2812 6.28365 38.2787 6.27925 38.2743 6.27485C38.2743 6.27485 38.2734 6.27485 38.2724 6.27485C38.2724 6.27485 38.2724 6.27387 38.2724 6.27289C38.2641 6.26457 38.2548 6.25821 38.246 6.25038C38.2406 6.245 38.2362 6.23864 38.2313 6.23276C38.2254 6.22787 38.219 6.22347 38.2137 6.21808C38.2053 6.20977 38.2 6.19949 38.1911 6.19166C38.1911 6.19166 38.1897 6.19117 38.1892 6.19166C38.1892 6.19166 38.1892 6.19068 38.1892 6.1897C38.1853 6.18579 38.1804 6.18285 38.1765 6.17894C38.1726 6.17502 38.1696 6.17013 38.1657 6.16621C38.1657 6.16621 38.1642 6.16572 38.1637 6.16621C38.1637 6.16621 38.1637 6.16524 38.1637 6.16426C37.9763 5.9602 37.6416 6.01697 37.4606 6.12364C36.4692 6.70693 35.5047 7.33475 34.6351 7.88525C34.6351 7.88525 33.6046 7.86372 32.3842 8.91775C32.097 9.13452 31.8552 9.4066 31.6282 9.69433C31.6238 9.69873 31.6199 9.7046 31.6164 9.70901C31.5171 9.83476 31.4202 9.96297 31.3233 10.0912C30.6387 10.9901 30.0417 11.958 29.3234 12.8271C28.7656 13.5023 24.5915 17.3798 23.5874 18.0923C23.2967 18.2988 22.9669 18.3879 22.597 18.3575C22.0245 18.3115 21.5161 17.9842 21.1902 17.5154L20.3935 16.1472C18.6402 13.3448 16.2474 10.9989 13.4117 9.30041C11.3594 8.0712 9.5332 6.49847 8.01234 4.65172L5.2153 1.25377C5.0773 1.08642 4.81306 1.11382 4.71422 1.30662C4.39615 1.92612 3.78888 3.23411 3.32353 4.99327C3.31227 5.03487 3.32206 5.07891 3.34946 5.11218C3.92786 5.81095 5.26717 7.35089 6.8624 8.65351C6.97348 8.74403 6.88246 8.92313 6.74447 8.88496C5.36846 8.51013 4.03062 7.90825 3.02944 7.39542C2.94772 7.35383 2.84887 7.4057 2.83713 7.49672C2.68152 8.74354 2.64139 10.1127 2.80581 11.5562C2.8107 11.6032 2.84055 11.6438 2.8841 11.6629C4.02572 12.1596 5.85143 12.8804 7.76816 13.3389C7.90713 13.3722 7.90273 13.5723 7.76229 13.5992C6.26982 13.8801 4.70688 13.9427 3.43656 13.9261C3.3475 13.9251 3.28193 14.0093 3.30591 14.0949C3.56085 14.9958 3.90632 15.9118 4.3619 16.8342C4.55029 17.2487 4.75532 17.6553 4.97504 18.0532C5.01271 18.1212 5.08562 18.1618 5.16343 18.1584C6.21207 18.107 7.47946 17.9964 8.75369 17.7713C8.97095 17.7331 9.08741 18.0189 8.90391 18.1417C8.03877 18.7201 7.11588 19.2183 6.25758 19.6283C6.14259 19.6836 6.1054 19.8304 6.18125 19.9327C6.69114 20.6236 7.25191 21.2774 7.86114 21.8866C7.86114 21.8866 10.8608 24.9763 10.9425 25.2185C12.6928 23.4261 15.5701 21.4394 18.7474 19.7047C14.4921 23.1672 12.1198 25.7235 10.9258 27.1758L10.0935 28.3439C9.66091 28.9507 9.2856 29.5951 8.97193 30.2709C7.92231 32.5292 6.19201 37.0966 6.19201 37.0966C6.0594 37.4543 6.16755 37.8072 6.39753 38.0371C6.40292 38.0425 6.4083 38.0479 6.41417 38.0528C6.41955 38.0582 6.42445 38.0641 6.42983 38.0694C6.66031 38.2999 7.01263 38.4076 7.37033 38.275C7.37033 38.275 11.9368 36.5447 14.1961 35.495C14.8719 35.1814 15.5168 34.8056 16.1231 34.3735L17.4095 33.457C18.0907 32.9715 19.0234 33.0489 19.615 33.6405L22.5804 36.6058C23.1896 37.2151 23.8433 37.7758 24.5343 38.2857C24.637 38.3611 24.7833 38.3244 24.8386 38.2094C25.2492 37.3516 25.7473 36.4277 26.3252 35.5631C26.4481 35.3796 26.7343 35.4965 26.6957 35.7133C26.4701 36.988 26.3605 38.2554 26.3086 39.3035C26.3047 39.3809 26.3458 39.4543 26.4138 39.4919C26.8112 39.7121 27.2178 39.9172 27.6327 40.1051C28.5551 40.5606 29.4717 40.9066 30.3721 41.1611C30.4577 41.185 30.5419 41.1195 30.5409 41.0304C30.5237 39.7596 30.5864 38.1967 30.8677 36.7047C30.8942 36.5638 31.0943 36.5593 31.1281 36.6988C31.5861 38.616 32.3069 40.4417 32.8041 41.5829C32.8231 41.6264 32.8633 41.6558 32.9107 41.6612C34.3543 41.8256 35.7234 41.7855 36.9703 41.6298C37.0618 41.6186 37.1136 41.5197 37.0715 41.4375C36.5587 40.4364 35.9568 39.0975 35.582 37.7225C35.5443 37.584 35.7229 37.4935 35.8135 37.6046C37.1161 39.1998 38.656 40.5391 39.3548 41.1175C39.3881 41.1449 39.4326 41.1542 39.4737 41.1434C41.2333 40.6786 42.5413 40.0713 43.1604 39.7528C43.3532 39.6539 43.3806 39.3897 43.2132 39.2517L43.2098 39.2492Z" />
    </svg>
  );
}

// Pi's mark is squares of 117.36 in an 800 box, 59 % of it. The box here is that square times 14/3 around the same middle:
// at 14 px each square is 3 px and the mark 12, with 1 px around it, as large as its neighbours and sharp.
function PiIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg className={className} fill="currentColor" height={size} width={size} viewBox="126.165 126.165 547.68 547.68" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path fillRule="evenodd" d="M165.29 165.29 H517.36 V400 H400 V517.36 H282.65 V634.72 H165.29 Z M282.65 282.65 V400 H400 V282.65 Z" />
      <path d="M517.36 400 H634.72 V634.72 H517.36 Z" />
    </svg>
  );
}

// Copilot wears GitHub's mark: the drawing of composer-voice/lift/public/service-marks/github.svg, its path unchanged. As a
// picture its currentColor was black in every theme.
function CopilotIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg className={className} fill="currentColor" height={size} width={size} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  );
}

function NodIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg className={className} fill="none" height={size} width={size} viewBox="0 0 21 21" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M16.375 12C16.375 16.0731 13.0731 19.375 9 19.375C4.9269 19.375 1.625 16.0731 1.625 12C1.625 7.9269 4.9269 4.625 9 4.625C13.0731 4.625 16.375 7.9269 16.375 12Z" stroke="currentColor" strokeWidth="3.25" />
      <circle cx="17" cy="4" r="4" fill="#FF91AC" /* ui-gate-ok: the pink of Nod's own mark, in every theme */ />
    </svg>
  );
}

function GrokIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg className={className} fill="currentColor" height={size} width={size} viewBox="40 40 432 432" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M210.484 312.759L343.465 210.383C349.984 205.364 359.302 207.322 362.408 215.117C378.758 256.231 371.454 305.64 338.925 339.563C306.397 373.487 261.137 380.927 219.768 363.983L174.577 385.803C239.394 432.008 318.104 420.581 367.289 369.251C406.303 328.564 418.386 273.104 407.088 223.091L407.19 223.198C390.807 149.726 411.218 120.359 453.03 60.3072C454.02 58.8833 455.01 57.4595 456 56L400.978 113.382V113.204L210.45 312.794" />
      <path d="M183.042 337.641C136.519 291.294 144.54 219.567 184.236 178.203C213.59 147.59 261.683 135.096 303.666 153.464L348.755 131.75C340.632 125.627 330.221 119.042 318.275 114.414C264.277 91.2407 199.63 102.774 155.735 148.516C113.513 192.549 100.236 260.254 123.036 318.027C140.069 361.206 112.148 391.748 84.0229 422.575C74.0561 433.503 64.0553 444.431 56 456L183.007 337.677" />
    </svg>
  );
}

function OmpIcon({ size, className }: { size: number; className?: string }) {
  const gradientId = `${useId().replace(/:/g, '')}-omp-gradient`;
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="oklch(0.7 0.24 340)" />
          <stop offset=".5" stopColor="oklch(0.62 0.21 295)" />
          <stop offset="1" stopColor="oklch(0.81 0.14 200)" />
        </linearGradient>
      </defs>
      <path fill={`url(#${gradientId})`} d="M10 14h44v9H43v33h-9V23h-9v22h-9V23H10z" />
    </svg>
  );
}

export function AgentLetterIcon({ letter, size = 14, className }: { letter: string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" className={className}>
      <rect width="14" height="14" rx="3" fill="currentColor" fillOpacity="0.2" />
      <text x="7" y="10.5" textAnchor="middle" fontSize="8.5" fill="currentColor" fontWeight="700" fontFamily="system-ui, -apple-system, sans-serif">
        {letter}
      </text>
    </svg>
  );
}

// Connector ids and provider ids resolve through the same marks used by the composer.
const ALIASES: Readonly<Record<string, string>> = {
  'claude-code': 'claude', anthropic: 'claude', openai: 'codex',
  'github-copilot': 'copilot', 'copilot-cli': 'copilot', 'gemini-cli': 'gemini', 'opencode-go': 'opencode',
};
const canonical = (agent: string | null | undefined) => agent ? ALIASES[agent] ?? agent : agent;

// THE LOGO OF GROK BUILD (Fire's app `cursor`) IS CURSOR'S CUBE, everywhere the app stands: setup, the rail, tabs, chat rows, the
// chat, Updates, settings, notices, the chooser. Its name is Grok Build. The rule: an app wears the logo its maker's own app wears,
// and Cursor.app (3.36.4, 26 December 2026) still has the cube, though its program is called Grok Build. The Grok mark names Grok
// itself: the model, and the Grok account in the usage bar. So don't "correct" this one to the Grok mark because the name says
// Grok; it changes on the day the icon of the maker's own app does, and then here alone.
const CURSOR_CUBE = new URL('../../assets/agent-icons/cursor.png', import.meta.url).href;

const FAVICONS: Readonly<Record<string, string>> = {
  minimax: new URL('../../assets/agent-icons/minimax.svg', import.meta.url).href,
  antigravity: new URL('../../assets/agent-icons/antigravity.png', import.meta.url).href,
  gemini: new URL('../../assets/agent-icons/gemini.png', import.meta.url).href,
  hermes: new URL('../../assets/agent-icons/hermes.png', import.meta.url).href,
  cursor: CURSOR_CUBE,
  'cursor-agent': CURSOR_CUBE,
  kimi: new URL('../../assets/agent-icons/kimi.png', import.meta.url).href,
  // Fire: Orca as a home in the side panel's rail; its app icon (Orca 1.4.255's icon.icns, 64 px).
  orca: new URL('../../assets/agent-icons/orca.png', import.meta.url).href,
};

const NAMES: Readonly<Record<string, string>> = {
  copilot: 'GitHub Copilot', minimax: 'MiniMax',
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
  omp: 'OMP',
  grok: 'Grok',
  antigravity: 'Antigravity',
  gemini: 'Gemini',
  hermes: 'Hermes',
  cursor: 'Grok Build',
  'cursor-agent': 'Cursor',
  kimi: 'Kimi',
  goose: 'Goose',
  pi: 'Pi',
  nod: 'Nod',
  orca: 'Orca',
};

/** An agent as Orca names it. Orca's "cursor" is cursor-agent, which it calls Cursor; Fire's own app of that id is Grok Build.
 *  For the name alone: both wear Cursor's cube. */
export const orcaAgent = <Agent extends string | null | undefined>(agent: Agent) => agent === 'cursor' ? 'cursor-agent' : agent;

/** Which mark an agent gets (Orca's order): its own SVG, else its bundled favicon, else its letter. Exported for tests. */
export function agentIconKind(agent: string | null | undefined): 'claude' | 'openai' | 'opencode' | 'goose' | 'pi' | 'copilot' | 'nod' | 'grok' | 'omp' | 'favicon' | 'letter' {
  agent = canonical(agent);
  if (agent === 'claude' || agent === 'claude-agent-teams') return 'claude';
  if (agent === 'codex') return 'openai';
  if (agent === 'opencode' || agent === 'opencode2') return 'opencode';
  if (agent === 'goose') return 'goose';
  if (agent === 'pi') return 'pi';
  if (agent === 'copilot') return 'copilot';
  if (agent === 'nod') return 'nod';
  if (agent === 'grok') return 'grok';
  if (agent === 'omp') return 'omp';
  if (agent && FAVICONS[agent]) return 'favicon';
  return 'letter';
}

export function agentIconName(agent: string | null | undefined): string {
  agent = canonical(agent);
  if (!agent) return 'Unknown agent';
  return NAMES[agent] ?? agent.charAt(0).toUpperCase() + agent.slice(1);
}

/** Orca's tiny provider mark for an agent (14px by default, Orca's size). */
export function AgentIcon({ agent, size = 14, className }: AgentIconProps) {
  agent = canonical(agent);
  switch (agentIconKind(agent)) {
    case 'claude':
      return <ClaudeIcon size={size} className={className} />;
    case 'openai':
      return <OpenAIIcon size={size} className={className} />;
    case 'opencode':
      return <OpenCodeIcon size={size} className={className} />;
    case 'goose':
      return <GooseIcon size={size} className={className} />;
    case 'pi':
      return <PiIcon size={size} className={className} />;
    case 'copilot':
      return <CopilotIcon size={size} className={className} />;
    case 'nod':
      return <NodIcon size={size} className={className} />;
    case 'grok':
      return <GrokIcon size={size} className={className} />;
    case 'omp':
      return <OmpIcon size={size} className={className} />;
    case 'favicon':
      return <img src={FAVICONS[agent!]} width={size} height={size} className={className} alt="" aria-hidden="true" style={{ borderRadius: 2 }} />;
    default:
      return <AgentLetterIcon letter={agent ? agentIconName(agent).charAt(0).toUpperCase() : '?'} size={size} className={className} />;
  }
}
