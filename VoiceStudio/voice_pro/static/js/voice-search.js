/**
 * voice-search.js — Tìm kiếm, duyệt và xem trước giọng nói.
 */

(function () {
    let currentPage = 0;
    let currentVoices = [];
    let searchTimeout = null;
    let previewAudio = null;

    document.addEventListener('DOMContentLoaded', () => {
        const btnSearch = document.getElementById('btnSearchVoices');
        const input = document.getElementById('voiceSearchInput');
        const btnMore = document.getElementById('btnLoadMoreVoices');
        const providerFilter = document.getElementById('voiceProviderFilter');

        btnSearch?.addEventListener('click', () => doSearch(true));
        input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(true); });
        input?.addEventListener('input', () => {
            clearTimeout(searchTimeout);
            searchTimeout = setTimeout(() => doSearch(true), 600);
        });
        providerFilter?.addEventListener('change', () => doSearch(true));
        document.getElementById('voiceLanguageFilter')?.addEventListener('change', () => doSearch(true));
        document.getElementById('voiceGenderFilter')?.addEventListener('change', () => doSearch(true));

        btnMore?.addEventListener('click', () => doSearch(false));
        doSearch(true);
    });

    async function doSearch(reset) {
        if (reset) { currentPage = 0; currentVoices = []; }

        const query = document.getElementById('voiceSearchInput')?.value || '';
        const language = document.getElementById('voiceLanguageFilter')?.value || '';
        const gender = document.getElementById('voiceGenderFilter')?.value || '';
        const provider = document.getElementById('voiceProviderFilter')?.value || 'elevenlabs';

        try {
            let url = '';
            if (provider === 'minimax') {
                const params = new URLSearchParams({ language, provider: 'minimax' });
                url = `/api/voices/popular?${params}`;
            } else {
                const params = new URLSearchParams({ q: query, language, gender, page: currentPage });
                url = `/api/voices/search?${params}`;
            }
            
            const resp = await fetch(url);
            const data = await resp.json();

            if (data.error) {
                showToast(`Lỗi tìm kiếm giọng nói: ${data.error}`, 'error');
                return;
            }

            if (reset) {
                currentVoices = data.voices || [];
            } else {
                currentVoices = currentVoices.concat(data.voices || []);
            }

            renderVoiceList(currentVoices);

            const btnMore = document.getElementById('btnLoadMoreVoices');
            if (data.has_more) {
                btnMore.style.display = 'inline-flex';
                currentPage++;
            } else {
                btnMore.style.display = 'none';
            }
        } catch (e) {
            showToast('Không thể tìm kiếm giọng nói', 'error');
        }
    }

    function renderVoiceList(voices) {
        const container = document.getElementById('voiceResults');

        if (!voices || voices.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">🔇</div>
                    <div class="empty-text">Không tìm thấy giọng nói</div>
                    <div class="empty-hint">Thử từ khóa hoặc bộ lọc khác</div>
                </div>`;
            return;
        }

        container.innerHTML = voices.map((v, i) => {
            const isSelected = App.selectedVoice?.voice_id === v.voice_id;
            const genderEmoji = v.gender === 'female' ? '👩' : v.gender === 'male' ? '👨' : '🎤';
            const tags = [];
            if (v.language) tags.push(v.language);
            if (v.gender) tags.push(v.gender);
            if (v.accent) tags.push(v.accent);
            if (v.use_case) tags.push(v.use_case);

            return `
                <div class="voice-card ${isSelected ? 'selected' : ''}"
                     id="voice-card-${i}" data-voice-idx="${i}">
                    <div class="voice-avatar">${genderEmoji}</div>
                    <div class="voice-info">
                        <div class="voice-name">${escapeHtml(v.name)}</div>
                        <div class="voice-meta">
                            ${tags.map(t => `<span class="voice-tag">${escapeHtml(t)}</span>`).join('')}
                        </div>
                    </div>
                    <div class="voice-actions">
                        ${v.preview_url
                            ? `<button class="btn btn-sm btn-icon" data-action="preview" data-idx="${i}" data-tooltip="Nghe thử">🔊</button>`
                            : ''
                        }
                        <button class="btn btn-sm btn-primary" data-action="select" data-idx="${i}">
                            ${isSelected ? '✓ Đã chọn' : 'Chọn'}
                        </button>
                    </div>
                </div>`;
        }).join('');

        container.querySelectorAll('[data-action]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = parseInt(btn.dataset.idx);
                const voice = currentVoices[idx];
                if (!voice) return;

                if (btn.dataset.action === 'select') {
                    selectVoice(voice);
                    renderVoiceList(currentVoices);
                    document.querySelector('[data-tab="tab-tts"]')?.click();
                } else if (btn.dataset.action === 'preview') {
                    previewVoice(voice);
                }
            });
        });

        container.querySelectorAll('.voice-card').forEach(card => {
            card.addEventListener('click', () => {
                const idx = parseInt(card.dataset.voiceIdx);
                const voice = currentVoices[idx];
                if (voice) {
                    selectVoice(voice);
                    renderVoiceList(currentVoices);
                }
            });
        });
    }

    function previewVoice(voice) {
        if (!voice.preview_url) {
            showToast('Không có bản xem trước', 'warning');
            return;
        }
        if (previewAudio) { previewAudio.pause(); previewAudio = null; }
        previewAudio = new Audio(voice.preview_url);
        previewAudio.play().catch(() => showToast('Không thể phát bản xem trước', 'error'));
        addLog(`Đang phát xem trước: ${voice.name}`, 'info');
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
})();
