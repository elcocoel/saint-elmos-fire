// Ported from stablyai/orca @ 4f816346 (v1.4.328): src/renderer/src/components/editor/document-media/MediaViewer.tsx,
// with its playback and volume memory (lib/editor/view-state/editor-view-state-cache.ts)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The source is the engine's URL for the file (Orca: a preview URL of its own scheme); it answers ranges, so the
//      player reads the parts it plays and seeks.
//   2. What the window can't play shows `unplayable` (the file tab's own view, with "Open with default app"), in place
//      of Orca's line. A video whose picture it can't decode counts too: the browser would play its sound over nothing.
//   3. Orca's notes on a video and its default-app button are left out (the button is in the tab's header).
//   4. Sized in our tokens (fm-file-media in ../../../files.css).
import { type JSX, type ReactNode, useEffect, useRef, useState } from 'react'

const MAX_REMEMBERED = 64
const playback = new Map<string, { currentTime: number; playbackRate: number }>()
/** One volume and mute choice for every player, so a new one opens at the user's last level. */
const volumePreference = { volume: 1, muted: false }

function remember(key: string, value: { currentTime: number; playbackRate: number }): void {
  playback.delete(key)
  playback.set(key, value)
  if (playback.size > MAX_REMEMBERED) {
    playback.delete(playback.keys().next().value!)
  }
}

export default function MediaViewer({
  src,
  audio,
  name,
  playbackKey,
  unplayable,
}: {
  src: string
  audio: boolean
  name: string
  /** Whose place and speed come back when the file shows again. */
  playbackKey: string
  unplayable: ReactNode
}): JSX.Element {
  const mediaRef = useRef<HTMLMediaElement | null>(null)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)

  useEffect(() => {
    const media = mediaRef.current
    if (!media) {
      return
    }
    let lastSyncedVolume = { ...volumePreference }
    media.volume = lastSyncedVolume.volume
    media.muted = lastSyncedVolume.muted
    const saveVolume = (): void => {
      lastSyncedVolume = { volume: media.volume, muted: media.muted }
      Object.assign(volumePreference, lastSyncedVolume)
    }
    // Loading a source resets playbackRate to defaultPlaybackRate, so speed is restored with position.
    const restorePlayback = (): void => {
      const saved = playback.get(playbackKey)
      if (!saved) {
        return
      }
      media.playbackRate = saved.playbackRate
      // Unfinalized recordings such as screen-captured WebM report Infinity and cannot seek reliably.
      if (Number.isFinite(media.duration)) {
        media.currentTime = Math.min(saved.currentTime, media.duration)
      }
    }
    const checkPicture = (): void => {
      if (media instanceof HTMLVideoElement && !media.videoWidth) {
        setFailedSrc(src)
      }
    }
    media.addEventListener('volumechange', saveVolume)
    media.addEventListener('loadedmetadata', restorePlayback, { once: true })
    media.addEventListener('loadeddata', checkPicture)
    // Strict Mode replays cleanup while retaining the DOM element.
    media.src = src
    return () => {
      media.removeEventListener('volumechange', saveVolume)
      media.removeEventListener('loadedmetadata', restorePlayback)
      media.removeEventListener('loadeddata', checkPicture)
      // volumechange is queued, so a change made right before leaving may not have fired yet.
      if (media.volume !== lastSyncedVolume.volume || media.muted !== lastSyncedVolume.muted) {
        saveVolume()
      }
      // NaN duration means metadata never loaded, so currentTime and playbackRate are still defaults.
      if (!Number.isNaN(media.duration)) {
        remember(playbackKey, { currentTime: media.ended ? 0 : media.currentTime, playbackRate: media.playbackRate })
      }
      media.pause()
      media.removeAttribute('src')
      media.load()
    }
  }, [src, playbackKey])

  if (failedSrc === src) {
    return <>{unplayable}</>
  }
  const playerProps = {
    ref: (element: HTMLMediaElement | null): void => {
      mediaRef.current = element
    },
    src,
    controls: true,
    preload: 'metadata',
    'aria-label': name,
    onError: (): void => setFailedSrc(src),
  }
  return (
    <div className="fm-file-media" data-file-media="">
      {audio ? <audio {...playerProps} /> : <video {...playerProps} playsInline />}
    </div>
  )
}
