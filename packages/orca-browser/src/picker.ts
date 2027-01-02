// Orca's picker (lift/) as one expression the engine evaluates in a page: what stands at a point, where it is, and all that
// is said of it. Orca joins the same pieces in grab-guest-script.ts and ends them with its own overlay, which listens to the
// page's mouse; in Fire the person looks at a picture of the page, so the pane draws the outline and asks by place.
import { COMPOSED_TREE_SCRIPT } from '../lift/src/shared/browser/element-grab/browser-composed-tree-script'
import { BROWSER_PICKER_FRAME_DOM_SCRIPT } from '../lift/src/shared/browser/element-grab/browser-picker-frame-dom'
import { GRAB_GUEST_CONTENT_SCRIPT } from '../lift/src/main/browser/element-grab/grab-guest-content-script'
import { GRAB_GUEST_ELEMENT_CONTEXT_SCRIPT } from '../lift/src/main/browser/element-grab/grab-guest-element-context-script'
import { GRAB_GUEST_FOUNDATION_SCRIPT } from '../lift/src/main/browser/element-grab/grab-guest-foundation-script'
import { GRAB_GUEST_REACT_SCRIPT } from '../lift/src/main/browser/element-grab/grab-guest-react-script'

export const PICKER =
  GRAB_GUEST_FOUNDATION_SCRIPT +
  COMPOSED_TREE_SCRIPT +
  BROWSER_PICKER_FRAME_DOM_SCRIPT +
  GRAB_GUEST_CONTENT_SCRIPT +
  GRAB_GUEST_ELEMENT_CONTEXT_SCRIPT +
  GRAB_GUEST_REACT_SCRIPT +
  `
  return {
    hit: function(x, y) {
      var el = pickerFrameDom.hit(document, x, y);
      var doc = el ? pickerFrameDom.ownerDocument(el) : null;
      return el && doc && el !== doc.documentElement && el !== doc.body ? el : null;
    },
    rect: function(el) { return pickerFrameDom.rect(el, document); },
    extract: extractPayload,
    react: getReactMetadata,
    // Where another site's frame draws its page: only the browser can look into it, so its window's size is told.
    frame: function(el, width, height) {
      var at = pickerFrameDom.measureFrame(el, { defaultView: { innerWidth: width, innerHeight: height } });
      var child = pickerFrameDom.ownerDocument(el);
      (pickerFrameDom.framesTo(child, document) || []).forEach(function(outer) {
        var box = at && pickerFrameDom.frameBounds(outer, child);
        at = box && { x: box.x + at.x * box.scaleX, y: box.y + at.y * box.scaleY, scaleX: at.scaleX * box.scaleX, scaleY: at.scaleY * box.scaleY };
        child = pickerFrameDom.ownerDocument(outer);
      });
      return at;
    }
  };
})()`
