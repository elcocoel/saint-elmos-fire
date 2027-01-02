// Lifted from: orca src/shared/browser/element-grab/browser-composed-tree-script.ts @ v1.4.329 (5295be1d143c)
// Mode: verbatim
// Modifications: none
// Why: page-named form controls (e.g. <form><input name="parentNode">) shadow DOM properties in the
// page's world, so native prototype getters are read before walking up the composed tree.
export const COMPOSED_TREE_SCRIPT = `  var composedSlotGetter = typeof Element === 'function' && Object.getOwnPropertyDescriptor(Element.prototype, 'assignedSlot');
  var composedParentGetter = typeof Node === 'function' && Object.getOwnPropertyDescriptor(Node.prototype, 'parentNode');
  function composedParent(element) {
    var slot = composedSlotGetter && composedSlotGetter.get ? composedSlotGetter.get.call(element) : element.assignedSlot;
    if (slot && slot.nodeType === 1 && slot.localName === 'slot') return slot;
    var parent = composedParentGetter && composedParentGetter.get ? composedParentGetter.get.call(element) : element.parentNode;
    if (parent && parent.nodeType === 11) return parent.host || null;
    return parent && parent.nodeType === 1 ? parent : null;
  }
`
