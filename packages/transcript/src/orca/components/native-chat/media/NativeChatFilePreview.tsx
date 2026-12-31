// Fire host file: what a press on a chat's file opens over the chat: a picture in the one large view every picture of a
// chat has (PanZoomImageDialog), anything else in Orca's text preview. For a link, a path, a tool's file, a file's card
// and the message box's chips alike.
'use client';

import { chatFileUrl } from '@elmo/orca-client/attachments-api';
import { PanZoomImageDialog } from '@elmo/ui/orca/components/editor/PanZoomImageDialog';
import { chatTextAttachmentName, isPicturePath } from '../../../shared/native-chat-text-attachment-references';
import { NativeChatTextAttachmentPreview } from './text/NativeChatTextAttachmentPreview';
import '../../../native-chat-media.css';

export function NativeChatFilePreview({ path, text, sessionId, onClose, onNotice }: {
  path: string;
  text?: string;
  sessionId: string | null;
  onClose: () => void;
  onNotice?: (text: string) => void;
}): React.JSX.Element {
  if (text === undefined && sessionId && isPicturePath(path)) {
    return (
      <PanZoomImageDialog
        open
        onOpenChange={(open) => { if (!open) onClose(); }}
        src={chatFileUrl(sessionId, path)}
        title={chatTextAttachmentName(path)}
        showTitle
        fallback={<span role="status" className="fm-md-image-label">Preview unavailable</span>}
        onNotice={onNotice}
      />
    );
  }
  return <NativeChatTextAttachmentPreview path={path} text={text} sessionId={sessionId} onNotice={onNotice} onClose={onClose} />;
}
