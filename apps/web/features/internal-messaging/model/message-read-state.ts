// Own send receipts can overtake a peer's still-undelivered SSE event.
export function receivedThroughMID(
  messages: { id: number; fromUserPublicID: string }[],
  peerID: string,
) {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].fromUserPublicID === peerID) return messages[index].id;
  }
  return 0;
}

export function canReadConversation(state: {
  open: boolean; enabled: boolean; visible: boolean; focused: boolean;
  nearBottom: boolean; selectedPeerID?: string; peerID: string;
}) {
  return state.enabled && state.open && state.visible && state.focused && state.nearBottom &&
    Boolean(state.peerID) && state.selectedPeerID === state.peerID;
}
