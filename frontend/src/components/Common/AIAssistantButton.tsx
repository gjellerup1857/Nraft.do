import { h } from 'preact';
import { showAISidebar } from '../../state/ui';
import { playUISound } from '../../utils/soundHaptics';
import { GeminiSparkleIcon } from './LineIcons';

export function AIAssistantButton() {
  if (showAISidebar.value) {
    return null;
  }

  return (
    <button
      type="button"
      class="nraft-assistant-fab"
      onClick={() => {
        showAISidebar.value = true;
        playUISound('ai');
      }}
      title="開啟助理"
      aria-label="助理"
    >
      <span class="nraft-assistant-fab__sparkle" aria-hidden="true">
        <GeminiSparkleIcon size={18} />
      </span>
      <span class="nraft-assistant-fab__text">助理</span>
    </button>
  );
}
