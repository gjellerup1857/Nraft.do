import { describe, it, expect } from 'vitest';
import { h, render } from 'preact';

describe('Test Environment Setup', () => {
  it('renders Preact element into DOM properly', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    render(h('div', { id: 'test-node' }, 'Hello Nraft'), container);
    const el = document.getElementById('test-node');
    expect(el).not.toBeNull();
    expect(el?.textContent).toBe('Hello Nraft');
    render(null, container);
    container.remove();
  });
});
