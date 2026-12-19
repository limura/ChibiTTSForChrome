export function send(type, fields) {
  return chrome.runtime.sendMessage({ target: 'background', type, ...fields });
}
