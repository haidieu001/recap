/**
 * tts-panel.js — Chuyển văn bản: nhập text, cài đặt giọng, tạo âm thanh, phát lại.
 */

(function () {
    let audioBlob = null;
    let isGenerating = false;
    document.addEventListener('DOMContentLoaded', () => {
        // ─── Provider & Voice Dropdown ───
        document.getElementById('ttsProviderSelect')?.addEventListener('change', (e) => {
            loadVoiceDropdown();
            // Toggle sliders visibility (ElevenLabs vs Minimax)
            const isMinimax = e.target.value === 'minimax';
            document.getElementById('sliderStability').parentElement.style.display = isMinimax ? 'none' : 'block';
            document.getElementById('sliderSimilarity').parentElement.style.display = isMinimax ? 'none' : 'block';
            document.getElementById('sliderStyle').parentElement.style.display = isMinimax ? 'none' : 'block';
            
            // Model selector options
            const modelSelect = document.getElementById('ttsModel');
            if (isMinimax) {
                modelSelect.innerHTML = '<option value="speech-01-turbo">speech-01-turbo</option><option value="speech-01-hd">speech-01-hd</option>';
            } else {
                modelSelect.innerHTML = '<option value="eleven_v3">Eleven v3 (Mới nhất)</option><option value="eleven_v2">Eleven v2</option><option value="eleven_multilingual_v2">Đa ngôn ngữ v2</option><option value="eleven_turbo_v2_5">Turbo v2.5</option>';
            }
        });
        
        loadVoiceDropdown();

        // ─── Slider ───
        const sliders = [
            { id: 'sliderStability', display: 'valStability', key: 'stability' },
            { id: 'sliderSimilarity', display: 'valSimilarity', key: 'similarity_boost' },
            { id: 'sliderSpeed', display: 'valSpeed', key: 'speed' },
            { id: 'sliderStyle', display: 'valStyle', key: 'style' },
        ];

        sliders.forEach(({ id, display, key }) => {
            const slider = document.getElementById(id);
            const label = document.getElementById(display);
            if (slider && label) {
                slider.addEventListener('input', () => {
                    label.textContent = parseFloat(slider.value).toFixed(2);
                    App.voiceSettings[key] = parseFloat(slider.value);
                });
            }
        });

        // ─── Voice dropdown change ───
        document.getElementById('ttsVoiceSelect')?.addEventListener('change', (e) => {
            const voiceId = e.target.value;
            if (!voiceId) {
                App.selectedVoice = null;
                document.getElementById('selectedVoiceName').textContent = 'Chua chon';
                document.getElementById('selectedVoiceMeta').textContent = 'Chon giong noi tu danh sach';
                return;
            }
            const opt = e.target.selectedOptions[0];
            App.selectedVoice = {
                voice_id: voiceId,
                name: opt.textContent,
            };
            document.getElementById('selectedVoiceName').textContent = opt.textContent;
            document.getElementById('selectedVoiceMeta').textContent = opt.dataset.meta || '';
            document.getElementById('selectedVoiceAvatar').textContent =
                opt.dataset.gender === 'female' ? '👩' : '👨';
        });

        // ─── Dem ky tu ───
        const textInput = document.getElementById('ttsTextInput');
        const charCount = document.getElementById('ttsCharCount');
        textInput?.addEventListener('input', () => {
            const len = textInput.value.length;
            charCount.textContent = `${len.toLocaleString('vi-VN')} / 5.000 ky tu`;
            charCount.className = 'char-counter';
            if (len > 4500) charCount.className = 'char-counter danger';
            else if (len > 3500) charCount.className = 'char-counter warn';
        });

        // ─── Nut bam ───
        document.getElementById('btnGenerate')?.addEventListener('click', generateSpeech);
        document.getElementById('btnStopTTS')?.addEventListener('click', stopGeneration);
        document.getElementById('btnClearText')?.addEventListener('click', () => {
            textInput.value = '';
            textInput.dispatchEvent(new Event('input'));
        });

        // ─── Dat lai cai dat ───
        document.getElementById('btnResetSettings')?.addEventListener('click', () => {
            document.getElementById('sliderStability').value = 0.75;
            document.getElementById('sliderSimilarity').value = 0.80;
            document.getElementById('sliderSpeed').value = 1.00;
            document.getElementById('sliderStyle').value = 0.30;
            document.getElementById('valStability').textContent = '0.75';
            document.getElementById('valSimilarity').textContent = '0.80';
            document.getElementById('valSpeed').textContent = '1.00';
            document.getElementById('valStyle').textContent = '0.30';
            App.voiceSettings = {
                stability: 0.75, similarity_boost: 0.80,
                style: 0.30, speed: 1.0, use_speaker_boost: true,
            };
            showToast('Da dat lai cai dat mac dinh', 'info');
        });

        // ─── Output directory ───
        document.getElementById('btnChooseOutputDir')?.addEventListener('click', async () => {
            const dir = prompt('Nhap duong dan thu muc luu file:', App.outputDir || './output');
            if (dir) {
                App.outputDir = dir;
                document.getElementById('outputDirPath').textContent = dir;
                document.getElementById('outputDirDisplay').style.display = 'block';
                showToast('Da thay doi thu muc luu: ' + dir, 'info');
            }
        });

        // ─── File upload ───
        document.getElementById('ttsFileInput')?.addEventListener('change', async (e) => {
            const files = e.target.files;
            if (!files || !files.length) return;

            const textInput = document.getElementById('ttsTextInput');
            let allText = textInput.value;

            for (const file of files) {
                const text = await file.text();
                if (allText) allText += '\n\n--- ' + file.name + ' ---\n\n';
                allText += text;
            }
            textInput.value = allText;
            textInput.dispatchEvent(new Event('input'));
            showToast(`Da nhap ${files.length} tep`, 'success');
            // Reset input
            e.target.value = '';
        });

        document.getElementById('btnDownloadAudio')?.addEventListener('click', downloadAudio);
        setupAudioPlayer();
    });

    async function loadVoiceDropdown() {
        try {
            const provider = document.getElementById('ttsProviderSelect')?.value || 'elevenlabs';
            const url = provider === 'minimax' ? '/api/voices/popular?provider=minimax' : '/api/voices/search?q=&language=&gender=&page=0&page_size=100';
            const resp = await fetch(url);
            const data = await resp.json();
            const select = document.getElementById('ttsVoiceSelect');
            if (!select) return;

            // Group voices
            const viVoices = [];
            const enVoices = [];
            data.voices?.forEach(v => {
                if (v.language === 'vi' || v.accent === 'vietnamese') viVoices.push(v);
                else enVoices.push(v);
            });

            select.innerHTML = '<option value="">-- Chon giong noi --</option>';

            if (viVoices.length) {
                const grpVi = document.createElement('optgroup');
                grpVi.label = '🇻🇳 Tieng Viet';
                viVoices.forEach(v => {
                    const opt = document.createElement('option');
                    opt.value = v.voice_id;
                    opt.textContent = v.name;
                    opt.dataset.meta = `${v.gender || ''} - ${v.language || 'vi'} - ${v.accent || ''}`;
                    opt.dataset.gender = v.gender || '';
                    grpVi.appendChild(opt);
                });
                select.appendChild(grpVi);
            }

            if (enVoices.length) {
                const grpEn = document.createElement('optgroup');
                grpEn.label = '🌍 Da ngon ngu (Premade)';
                enVoices.forEach(v => {
                    const opt = document.createElement('option');
                    opt.value = v.voice_id;
                    opt.textContent = v.name;
                    opt.dataset.meta = `${v.gender || ''} - ${v.language || 'en'} - ${v.accent || ''}`;
                    opt.dataset.gender = v.gender || '';
                    grpEn.appendChild(opt);
                });
                select.appendChild(grpEn);
            }

            // Auto-select first Vietnamese voice if available
            if (viVoices.length) {
                select.value = viVoices[0].voice_id;
                select.dispatchEvent(new Event('change'));
            } else if (enVoices.length) {
                select.value = enVoices[0].voice_id;
                select.dispatchEvent(new Event('change'));
            }
        } catch (e) {
            console.error('Failed to load voices:', e);
        }
    }

    async function generateSpeech() {
        const text = document.getElementById('ttsTextInput')?.value?.trim();
        if (!text) {
            showToast('Vui long nhap van ban', 'warning');
            return;
        }
        if (!App.selectedVoice) {
            showToast('Vui long chon giong noi truoc', 'warning');
            return;
        }

        isGenerating = true;
        const btnGenerate = document.getElementById('btnGenerate');
        const btnStop = document.getElementById('btnStopTTS');
        const chunkProgress = document.getElementById('ttsChunkProgress');

        // Show chunk progress for long text
        const isLongText = text.length > 5000;
        if (isLongText) {
            chunkProgress.style.display = 'block';
            document.getElementById('ttsChunkLabel').textContent = 'Dang chia van ban va xu ly...';
            document.getElementById('ttsChunkPct').textContent = '0%';
            document.getElementById('ttsChunkBar').style.width = '0%';
        }

        btnGenerate.innerHTML = '<span class="spinner"></span> Dang tao...';
        btnGenerate.disabled = true;
        btnStop.style.display = 'inline-flex';

        const charCount = text.length;
        const estChunks = Math.ceil(charCount / 5000);
        addLog(`Dang tao giong noi: ${charCount} ky tu (${estChunks} chunk)`, 'info');

        // Listen for chunk progress via SSE
        const chunkHandler = (evt) => {
            if (evt.type === 'tts_chunk') {
                const d = evt.data;
                document.getElementById('ttsChunkLabel').textContent =
                    `Chunk ${d.done}/${d.total}`;
                document.getElementById('ttsChunkPct').textContent = d.progress + '%';
                document.getElementById('ttsChunkBar').style.width = d.progress + '%';
                chunkProgress.style.display = 'block';
            }
        };
        if (window._ttsChunkHandler) window.removeEventListener('sse_event', window._ttsChunkHandler);
        window._ttsChunkHandler = chunkHandler;
        window.addEventListener('sse_event', chunkHandler);

        try {
            // Use smart endpoint (auto-handles chunking for long text)
            const provider = document.getElementById('ttsProviderSelect')?.value || 'elevenlabs';
            const resp = await fetch('/api/tts/smart', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    text,
                    provider,
                    voice_id: App.selectedVoice.voice_id,
                    model_id: getCurrentModel(),
                    language: getCurrentLanguage(),
                    voice_settings: getCurrentVoiceSettings(),
                    output_dir: App.outputDir || '',
                }),
            });

            if (!resp.ok) {
                const err = await resp.json().catch(() => ({ error: 'Loi khong xac dinh' }));
                throw new Error(err.error || `HTTP ${resp.status}`);
            }

            audioBlob = await resp.blob();
            const url = URL.createObjectURL(audioBlob);
            const audioEl = document.getElementById('audioElement');
            audioEl.src = url;

            document.getElementById('btnPlay').disabled = false;
            document.getElementById('btnDownloadAudio').disabled = false;

            if (isLongText) {
                document.getElementById('ttsChunkLabel').textContent = 'Hoan tat!';
                document.getElementById('ttsChunkPct').textContent = '100%';
                document.getElementById('ttsChunkBar').style.width = '100%';
            }

            showToast('Tao giong noi thanh cong!', 'success');
            addLog(`Tao giong noi hoan tat (${estChunks} chunk)`, 'success');

            // Auto download if enabled
            if (document.getElementById('chkAutoDownload')?.checked) {
                downloadAudio();
            }
        } catch (e) {
            showToast(`Tao giong that bai: ${e.message}`, 'error');
            addLog(`Loi tao giong: ${e.message}`, 'error');
        } finally {
            isGenerating = false;
            btnGenerate.innerHTML = '▶ Tao Giong Noi';
            btnGenerate.disabled = false;
            btnStop.style.display = 'none';
            window.removeEventListener('sse_event', chunkHandler);
            // Hide progress after 3s
            setTimeout(() => { chunkProgress.style.display = 'none'; }, 3000);
        }
    }

    function stopGeneration() {
        isGenerating = false;
        showToast('Đã dừng tạo giọng', 'warning');
    }

    function downloadAudio() {
        if (!audioBlob) return;
        const url = URL.createObjectURL(audioBlob);
        const a = document.createElement('a');
        a.href = url;
        const voiceName = App.selectedVoice?.name || 'audio';
        a.download = `${voiceName}_${Date.now()}.mp3`;
        a.click();
        URL.revokeObjectURL(url);
        addLog(`Đã tải về: ${a.download}`, 'success');
    }

    function setupAudioPlayer() {
        const audioEl = document.getElementById('audioElement');
        const btnPlay = document.getElementById('btnPlay');
        const waveform = document.getElementById('audioWaveform');
        const progress = document.getElementById('waveformProgress');
        const currentTime = document.getElementById('audioCurrent');
        const duration = document.getElementById('audioDuration');
        let isPlaying = false;

        btnPlay?.addEventListener('click', () => {
            if (!audioEl.src) return;
            if (isPlaying) {
                audioEl.pause(); btnPlay.textContent = '▶'; isPlaying = false;
            } else {
                audioEl.play().catch(() => {}); btnPlay.textContent = '⏸'; isPlaying = true;
            }
        });

        audioEl?.addEventListener('timeupdate', () => {
            if (audioEl.duration) {
                const pct = (audioEl.currentTime / audioEl.duration) * 100;
                progress.style.width = pct + '%';
                currentTime.textContent = formatDuration(audioEl.currentTime);
            }
        });

        audioEl?.addEventListener('loadedmetadata', () => {
            duration.textContent = formatDuration(audioEl.duration);
        });

        audioEl?.addEventListener('ended', () => {
            btnPlay.textContent = '▶'; isPlaying = false; progress.style.width = '0%';
        });

        waveform?.addEventListener('click', (e) => {
            if (!audioEl.duration) return;
            const rect = waveform.getBoundingClientRect();
            const pct = (e.clientX - rect.left) / rect.width;
            audioEl.currentTime = pct * audioEl.duration;
        });
    }
})();
