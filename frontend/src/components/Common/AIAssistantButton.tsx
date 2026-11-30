import { h } from 'preact';
import { showAISidebar } from '../../state/ui';
import { playUISound } from '../../utils/soundHaptics';

export function AIAssistantButton() {
  if (showAISidebar.value) {
    return null;
  }

  return (
    <button
      class="nraft-assistant-fab"
      onClick={() => {
        showAISidebar.value = true;
        playUISound('ai');
      }}
      title="開啟助理"
      aria-label="助理"
    >
      <div class="nraft-assistant-fab__rainbow-ring">
        <span class="nraft-assistant-fab__inner-dot" />
      </div>
      <span class="nraft-assistant-fab__text">助理</span>
    </button>
  );
}
