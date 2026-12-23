// Lifted from: orca src/shared/terminal/input/image-paste-following-text.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
// Separate later text from pasted image paths (pngadd → png add), matching desktop mixed-path drops.
export const IMAGE_PASTE_FOLLOWING_TEXT_SEPARATOR = ' '

export function separateImagePasteFromFollowingText(
  framedImagePaste: string,
  followedByNonImageInput: boolean
): string {
  return followedByNonImageInput
    ? `${framedImagePaste}${IMAGE_PASTE_FOLLOWING_TEXT_SEPARATOR}`
    : framedImagePaste
}

export function imagePasteWritesFollowedByText(
  framedImagePastes: readonly string[],
  followedByText: boolean
): string[] {
  return framedImagePastes.map((paste, index) =>
    separateImagePasteFromFollowingText(
      paste,
      index === framedImagePastes.length - 1 && followedByText
    )
  )
}
