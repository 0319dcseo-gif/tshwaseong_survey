/**
 * 화성센터 관리자 도구 - PDF 설문 자동 인식 · 시각적 설문 빌더 · GitHub API 직접 저장 모듈
 * (외부 AI 토큰 0원 / 브라우저 내 무료 PDF.js + 한국어 규칙 파서 + GitHub REST API)
 */
(function () {
  'use strict';

  var PDFJS_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
  var PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function utf8ToBase64(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }

  function base64ToUtf8(b64) {
    var bin = atob(b64.replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  function loadPdfJs() {
    return new Promise(function (resolve, reject) {
      if (window.pdfjsLib) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
        resolve(window.pdfjsLib);
        return;
      }
      var s = document.createElement('script');
      s.src = PDFJS_CDN;
      s.onload = function () {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
          resolve(window.pdfjsLib);
        } else {
          reject(new Error('PDF.js 로드 실패'));
        }
      };
      s.onerror = function () {
        reject(new Error('PDF 분석 라이브러리(CDN)를 불러올 수 없습니다. 인터넷 연결을 확인해 주세요.'));
      };
      document.head.appendChild(s);
    });
  }

  // PDF에서 Y좌표 기준으로 줄 단위 텍스트 추출
  function extractLinesFromPdf(file) {
    return loadPdfJs().then(function (pdfjsLib) {
      return new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () {
          var task = pdfjsLib.getDocument({ data: new Uint8Array(reader.result) });
          task.promise
            .then(function (pdf) {
              var pagePromises = [];
              for (var p = 1; p <= pdf.numPages; p++) {
                pagePromises.push(
                  pdf.getPage(p).then(function (page) {
                    return page.getTextContent().then(function (tc) {
                      var rows = [];
                      tc.items.forEach(function (item) {
                        var str = (item.str || '').trim();
                        if (!str) return;
                        var y = Math.round(item.transform[5] / 4) * 4;
                        var x = item.transform[4];
                        var row = null;
                        for (var r = 0; r < rows.length; r++) {
                          if (Math.abs(rows[r].y - y) <= 5) {
                            row = rows[r];
                            break;
                          }
                        }
                        if (!row) {
                          row = { y: y, items: [] };
                          rows.push(row);
                        }
                        row.items.push({ x: x, str: str });
                      });
                      rows.sort(function (a, b) {
                        return b.y - a.y;
                      });
                      return rows.map(function (r) {
                        r.items.sort(function (a, b) {
                          return a.x - b.x;
                        });
                        return r.items.map(function (it) { return it.str; }).join(' ').replace(/\s+/g, ' ').trim();
                      });
                    });
                  })
                );
              }
              return Promise.all(pagePromises);
            })
            .then(function (pages) {
              var allLines = [];
              pages.forEach(function (lines) {
                lines.forEach(function (line) {
                  if (line) allLines.push(line);
                });
              });
              resolve(allLines);
            })
            .catch(reject);
        };
        reader.onerror = function () {
          reject(new Error('PDF 파일을 읽을 수 없습니다.'));
        };
        reader.readAsArrayBuffer(file);
      });
    });
  }

  // 한국어 설문지 규칙 기반 자동 파서 (AI 토큰 0원)
  function parseKoreanSurveyLines(lines, fileName) {
    var title = '';
    for (var t = 0; t < Math.min(8, lines.length); t++) {
      if (/만족도|설문|조사|평가/.test(lines[t]) && lines[t].length <= 45) {
        title = lines[t].replace(/^[\[\(【\s]+|[\]\)】\s]+$/g, '');
        break;
      }
    }
    if (!title) {
      title = (fileName || '신규 설문조사').replace(/\.pdf$/i, '');
    }

    var questions = [];
    var currentQ = null;
    var qStartRe = /^(?:Q\s*\d+|문\s*\d+|\d{1,2})\s*[\.\)]\s+(.+)/i;
    var circleChoiceRe = /[①②③④⑤⑥⑦⑧]\s*[^①②③④⑤⑥⑦⑧]+/g;
    var boxChoiceRe = /[□☐○◯]\s*[^□☐○◯]+/g;

    function pushCurrent() {
      if (!currentQ) return;
      var label = currentQ.label.replace(/\s+/g, ' ').trim();
      if (label.length < 2) return;

      var opts = currentQ.options
        .map(function (o) { return o.replace(/^[①②③④⑤⑥⑦⑧□☐○◯\d\.\)\s]+/, '').trim(); })
        .filter(function (o) { return o.length > 0; });

      var type = 'slider10';
      var isFiveScaleOpts =
        opts.length === 5 &&
        opts.some(function (o) { return /매우\s*(만족|그렇다|불만족|좋)/.test(o); });

      if (isFiveScaleOpts) {
        type = 'scale5';
        opts = [];
      } else if (opts.length >= 2) {
        type = 'radio';
      } else if (/의견|개선|불편|건의|바라는|자유롭게|기타\s*사항|서술|작성/.test(label)) {
        type = 'textarea';
      } else if (/연령|나이|경력/.test(label)) {
        type = 'number';
      } else if (/일자|날짜|생년월일/.test(label)) {
        type = 'date';
      } else if (/5점|매우\s*그렇다/.test(label)) {
        type = 'scale5';
      }

      questions.push({
        id: 'q' + (questions.length + 1),
        type: type,
        label: label,
        required: type !== 'textarea',
        options: opts
      });
    }

    lines.forEach(function (line) {
      // 척도 안내 헤더 줄 등은 건너뛰기
      if (/^(매우\s*불만족|전혀\s*그렇지|구분\s+문항|번호\s+평가|페이지|Page\s*\d)/i.test(line)) {
        return;
      }

      var m = line.match(qStartRe);
      if (m) {
        pushCurrent();
        var body = m[1].trim();
        var inlineChoices = body.match(circleChoiceRe);
        if (inlineChoices && inlineChoices.length >= 2) {
          var firstIdx = body.indexOf(inlineChoices[0]);
          currentQ = {
            label: body.slice(0, firstIdx).trim() || body,
            options: inlineChoices
          };
        } else {
          currentQ = { label: body, options: [] };
        }
        return;
      }

      if (currentQ) {
        var cMatches = line.match(circleChoiceRe);
        var bMatches = line.match(boxChoiceRe);
        if (cMatches && cMatches.length >= 1) {
          currentQ.options = currentQ.options.concat(cMatches);
        } else if (bMatches && bMatches.length >= 2) {
          currentQ.options = currentQ.options.concat(bMatches);
        } else if (
          currentQ.options.length === 0 &&
          line.length <= 60 &&
          !/^(Ⅰ|Ⅱ|Ⅲ|Ⅳ|\d+\s*\.\s*기초|\[)/.test(line)
        ) {
          // 줄바꿈으로 이어진 문항 텍스트 합치기
          currentQ.label += ' ' + line;
        }
      }
    });

    pushCurrent();

    return {
      title: title,
      badge: '추가 설문',
      description: '교육에 참여해 주셔서 감사합니다. 각 문항에 응답해 주세요.',
      questions: questions
    };
  }

  window.initHwaseongSurveyBuilder = function (hooks) {
    var onSurveysChanged = (hooks && hooks.onSurveysChanged) || function () {};
    var surveysList = [];
    var editingId = null;
    var draftQuestions = [];

    var pdfInput = document.getElementById('pdfFileInput');
    var pdfStatus = document.getElementById('pdfParseStatus');
    var rawTextPre = document.getElementById('pdfRawText');
    var rawDetails = document.getElementById('pdfRawDetails');
    var titleInput = document.getElementById('builderTitle');
    var badgeInput = document.getElementById('builderBadge');
    var descInput = document.getElementById('builderDesc');
    var qListEl = document.getElementById('builderQuestionsList');
    var savedListEl = document.getElementById('savedSurveysList');

    var ghOwnerEl = document.getElementById('ghOwner');
    var ghRepoEl = document.getElementById('ghRepo');
    var ghTokenEl = document.getElementById('ghToken');
    var ghRememberEl = document.getElementById('ghRemember');
    var ghStatusEl = document.getElementById('ghPublishStatus');

    // GitHub Pages URL에서 owner/repo 자동 추정 + localStorage 복원
    function initGithubFields() {
      var savedOwner = localStorage.getItem('hs_gh_owner') || '';
      var savedRepo = localStorage.getItem('hs_gh_repo') || '';
      var savedToken = localStorage.getItem('hs_gh_token') || '';

      if (!savedOwner && /\.github\.io$/i.test(window.location.hostname)) {
        savedOwner = window.location.hostname.replace(/\.github\.io$/i, '');
      }
      if (!savedRepo && /\.github\.io$/i.test(window.location.hostname)) {
        var seg = window.location.pathname.split('/').filter(Boolean);
        if (seg.length > 0 && seg[0] !== 'qr.html') savedRepo = seg[0];
      }

      ghOwnerEl.value = savedOwner;
      ghRepoEl.value = savedRepo || 'hwaseong-survey';
      if (savedToken) {
        ghTokenEl.value = savedToken;
        ghRememberEl.checked = true;
      }
    }

    function saveGithubPrefs() {
      localStorage.setItem('hs_gh_owner', ghOwnerEl.value.trim());
      localStorage.setItem('hs_gh_repo', ghRepoEl.value.trim());
      if (ghRememberEl.checked && ghTokenEl.value.trim()) {
        localStorage.setItem('hs_gh_token', ghTokenEl.value.trim());
      } else {
        localStorage.removeItem('hs_gh_token');
      }
    }

    // 기존 surveys.json 불러오기
    function loadExistingSurveys() {
      if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
        renderSavedList();
        return;
      }
      fetch('./surveys.json?v=' + Date.now())
        .then(function (r) { return r.ok ? r.json() : { surveys: [] }; })
        .then(function (data) {
          surveysList = Array.isArray(data && data.surveys) ? data.surveys : [];
          renderSavedList();
          onSurveysChanged(surveysList);
        })
        .catch(function () {
          renderSavedList();
        });
    }

    function renderDraftQuestions() {
      if (draftQuestions.length === 0) {
        qListEl.innerHTML =
          '<div class="builder-empty">아직 문항이 없습니다. 위에서 PDF를 업로드하거나 아래 <strong>+ 문항 직접 추가</strong> 버튼을 눌러주세요.</div>';
        return;
      }

      qListEl.innerHTML = draftQuestions
        .map(function (q, i) {
          var isRadio = q.type === 'radio';
          var optsStr = (q.options || []).join(', ');
          return (
            '<div class="builder-q-item" data-qidx="' + i + '">' +
              '<div class="builder-q-head">' +
                '<span class="builder-q-num">문항 ' + (i + 1) + '</span>' +
                '<div class="builder-q-btns">' +
                  '<button type="button" class="mini-btn" data-act="up" data-qidx="' + i + '">↑</button>' +
                  '<button type="button" class="mini-btn" data-act="down" data-qidx="' + i + '">↓</button>' +
                  '<button type="button" class="mini-btn danger" data-act="del" data-qidx="' + i + '">삭제</button>' +
                '</div>' +
              '</div>' +
              '<input type="text" class="bq-label" data-qidx="' + i + '" value="' + esc(q.label) + '" placeholder="설문 문항 내용을 입력하세요">' +
              '<div class="builder-q-row">' +
                '<select class="bq-type" data-qidx="' + i + '">' +
                  '<option value="slider10"' + (q.type === 'slider10' ? ' selected' : '') + '>0~10점 슬라이더</option>' +
                  '<option value="scale5"' + (q.type === 'scale5' ? ' selected' : '') + '>5점 척도 (매우불만족~매우만족)</option>' +
                  '<option value="radio"' + (q.type === 'radio' ? ' selected' : '') + '>객관식 (단일선택)</option>' +
                  '<option value="textarea"' + (q.type === 'textarea' ? ' selected' : '') + '>주관식 (긴 의견)</option>' +
                  '<option value="text"' + (q.type === 'text' ? ' selected' : '') + '>단답형 텍스트</option>' +
                  '<option value="number"' + (q.type === 'number' ? ' selected' : '') + '>숫자 입력</option>' +
                  '<option value="date"' + (q.type === 'date' ? ' selected' : '') + '>날짜 선택</option>' +
                '</select>' +
                '<label class="bq-req-label">' +
                  '<input type="checkbox" class="bq-req" data-qidx="' + i + '"' + (q.required !== false ? ' checked' : '') + '> 필수' +
                '</label>' +
              '</div>' +
              '<div class="bq-opts-wrap" style="display:' + (isRadio ? 'block' : 'none') + ';margin-top:8px;">' +
                '<input type="text" class="bq-opts" data-qidx="' + i + '" value="' + esc(optsStr) + '" placeholder="객관식 보기를 쉼표(,)로 구분해 입력 (예: 매우만족, 만족, 보통)">' +
              '</div>' +
            '</div>'
          );
        })
        .join('');
    }

    function renderSavedList() {
      if (surveysList.length === 0) {
        savedListEl.innerHTML =
          '<div class="builder-empty">등록된 추가 설문이 없습니다. 새 설문을 만들어 추가하면 메인 화면과 QR 생성기에 자동 표시됩니다.</div>';
        return;
      }

      savedListEl.innerHTML = surveysList
        .map(function (sv, idx) {
          return (
            '<div class="saved-sv-row">' +
              '<div class="saved-sv-info">' +
                '<strong>' + esc(sv.title) + '</strong>' +
                '<span>' + esc(sv.badge || '추가 설문') + ' · 총 ' + ((sv.questions || []).length) + '문항 · ID: ' + esc(sv.id) + '</span>' +
              '</div>' +
              '<div class="builder-q-btns">' +
                '<button type="button" class="mini-btn" data-svact="edit" data-svidx="' + idx + '">수정</button>' +
                '<button type="button" class="mini-btn danger" data-svact="remove" data-svidx="' + idx + '">삭제</button>' +
              '</div>' +
            '</div>'
          );
        })
        .join('');
    }

    function buildCurrentDraftObject() {
      var title = titleInput.value.trim();
      if (!title) {
        alert('설문 제목을 입력해 주세요.');
        titleInput.focus();
        return null;
      }
      var validQs = draftQuestions.filter(function (q) { return q.label && q.label.trim(); });
      if (validQs.length === 0) {
        alert('최소 1개 이상의 문항을 입력해 주세요.');
        return null;
      }
      var today = new Date().toISOString().slice(0, 10);
      return {
        id: editingId || ('sv-' + Date.now().toString(36)),
        title: title,
        badge: badgeInput.value.trim() || '추가 설문',
        description: descInput.value.trim() || '각 문항에 응답한 뒤 설문 제출 완료 버튼을 눌러주세요.',
        createdAt: today,
        questions: validQs.map(function (q, i) {
          return {
            id: 'q' + (i + 1),
            type: q.type,
            label: q.label.trim(),
            required: q.required !== false,
            options: q.type === 'radio' ? (q.options || []) : []
          };
        })
      };
    }

    // PDF 업로드 처리
    pdfInput.addEventListener('change', function () {
      var file = this.files && this.files[0];
      if (!file) return;
      pdfStatus.className = 'diag-result';
      pdfStatus.textContent = '⏳ PDF 텍스트를 브라우저에서 직접 분석 중입니다... (AI 토큰 0원)';

      extractLinesFromPdf(file)
        .then(function (lines) {
          var fullText = lines.join('\n');
          rawTextPre.textContent = fullText || '(추출된 텍스트 없음)';
          rawDetails.style.display = 'block';

          if (fullText.replace(/\s/g, '').length < 15) {
            pdfStatus.className = 'diag-result err';
            pdfStatus.innerHTML =
              '⚠️ <strong>글자 정보가 없는 스캔(이미지) PDF입니다.</strong><br>' +
              '한글(HWP) 또는 워드 원본 파일에서 <strong>[다른 이름으로 저장 → PDF]</strong>로 만든 텍스트 PDF를 올리시거나, 아래 <strong>+ 문항 직접 추가</strong> 버튼으로 바로 작성해 주세요.';
            return;
          }

          var parsed = parseKoreanSurveyLines(lines, file.name);
          editingId = null;
          titleInput.value = parsed.title;
          badgeInput.value = parsed.badge;
          descInput.value = parsed.description;
          draftQuestions = parsed.questions;
          renderDraftQuestions();

          if (parsed.questions.length > 0) {
            pdfStatus.className = 'diag-result ok';
            pdfStatus.innerHTML =
              '✅ <strong>PDF 분석 완료!</strong> 제목 <code>' + esc(parsed.title) + '</code>과 문항 <strong>' + parsed.questions.length + '개</strong>를 자동 추출했습니다.<br>' +
              '아래에서 문항 내용·유형을 확인/수정한 뒤 <strong>목록에 추가 → GitHub 저장</strong>을 눌러주세요.';
          } else {
            pdfStatus.className = 'diag-result err';
            pdfStatus.innerHTML =
              '⚠️ 텍스트는 추출되었으나 번호(1., 2. 등)가 붙은 문항을 자동으로 찾지 못했습니다.<br>' +
              '아래 <strong>[추출된 원본 텍스트 보기]</strong>를 펼쳐 복사한 뒤 문항을 추가해 주세요.';
          }
        })
        .catch(function (err) {
          pdfStatus.className = 'diag-result err';
          pdfStatus.textContent = '❌ PDF 분석 실패: ' + err.message;
        });
    });

    // 문항 편집 이벤트 위임
    qListEl.addEventListener('input', function (e) {
      var idx = parseInt(e.target.dataset.qidx, 10);
      if (isNaN(idx) || !draftQuestions[idx]) return;
      if (e.target.classList.contains('bq-label')) {
        draftQuestions[idx].label = e.target.value;
      } else if (e.target.classList.contains('bq-opts')) {
        draftQuestions[idx].options = e.target.value
          .split(',')
          .map(function (s) { return s.trim(); })
          .filter(Boolean);
      }
    });

    qListEl.addEventListener('change', function (e) {
      var idx = parseInt(e.target.dataset.qidx, 10);
      if (isNaN(idx) || !draftQuestions[idx]) return;
      if (e.target.classList.contains('bq-type')) {
        draftQuestions[idx].type = e.target.value;
        renderDraftQuestions();
      } else if (e.target.classList.contains('bq-req')) {
        draftQuestions[idx].required = e.target.checked;
      }
    });

    qListEl.addEventListener('click', function (e) {
      var act = e.target.dataset.act;
      if (!act) return;
      var idx = parseInt(e.target.dataset.qidx, 10);
      if (act === 'del') {
        draftQuestions.splice(idx, 1);
      } else if (act === 'up' && idx > 0) {
        var tmp = draftQuestions[idx - 1];
        draftQuestions[idx - 1] = draftQuestions[idx];
        draftQuestions[idx] = tmp;
      } else if (act === 'down' && idx < draftQuestions.length - 1) {
        var tmp2 = draftQuestions[idx + 1];
        draftQuestions[idx + 1] = draftQuestions[idx];
        draftQuestions[idx] = tmp2;
      }
      renderDraftQuestions();
    });

    document.getElementById('addQuestionBtn').addEventListener('click', function () {
      draftQuestions.push({
        id: 'q' + (draftQuestions.length + 1),
        type: 'slider10',
        label: '',
        required: true,
        options: []
      });
      renderDraftQuestions();
    });

    document.getElementById('previewSurveyBtn').addEventListener('click', function () {
      var obj = buildCurrentDraftObject();
      if (!obj) return;
      sessionStorage.setItem('hs_preview_survey', JSON.stringify(obj));
      window.open('./custom/?preview=1', '_blank');
    });

    document.getElementById('addToListBtn').addEventListener('click', function () {
      var obj = buildCurrentDraftObject();
      if (!obj) return;
      var existIdx = -1;
      for (var i = 0; i < surveysList.length; i++) {
        if (surveysList[i].id === obj.id) {
          existIdx = i;
          break;
        }
      }
      if (existIdx > -1) {
        surveysList[existIdx] = obj;
      } else {
        surveysList.push(obj);
      }
      editingId = null;
      titleInput.value = '';
      badgeInput.value = '추가 설문';
      descInput.value = '';
      draftQuestions = [];
      renderDraftQuestions();
      renderSavedList();
      onSurveysChanged(surveysList);

      ghStatusEl.className = 'diag-result ok';
      ghStatusEl.innerHTML =
        '✅ <strong>' + esc(obj.title) + '</strong> 설문이 임시 목록에 추가되었습니다.<br>' +
        '실제 웹사이트에 반영하려면 아래 <strong>[🚀 GitHub에 바로 저장 · 배포하기]</strong> 또는 <strong>[💾 surveys.json 다운로드]</strong>를 실행하세요.';
    });

    savedListEl.addEventListener('click', function (e) {
      var act = e.target.dataset.svact;
      if (!act) return;
      var idx = parseInt(e.target.dataset.svidx, 10);
      var sv = surveysList[idx];
      if (!sv) return;
      if (act === 'edit') {
        editingId = sv.id;
        titleInput.value = sv.title;
        badgeInput.value = sv.badge || '추가 설문';
        descInput.value = sv.description || '';
        draftQuestions = JSON.parse(JSON.stringify(sv.questions || []));
        renderDraftQuestions();
        titleInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (act === 'remove') {
        if (!confirm('"' + sv.title + '" 설문을 목록에서 삭제할까요? (GitHub 저장 버튼을 눌러야 실제 반영됩니다)')) return;
        surveysList.splice(idx, 1);
        renderSavedList();
        onSurveysChanged(surveysList);
      }
    });

    // JSON 파일 다운로드 (GitHub 토큰 없이 수동 업로드용)
    document.getElementById('downloadJsonBtn').addEventListener('click', function () {
      var jsonStr = JSON.stringify({ surveys: surveysList }, null, 2);
      var blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'surveys.json';
      a.click();
      ghStatusEl.className = 'diag-result ok';
      ghStatusEl.innerHTML =
        '💾 <code>surveys.json</code> 파일이 다운로드되었습니다.<br>' +
        'GitHub 저장소 메인 화면 → <strong>Add file → Upload files</strong>에서 이 파일만 끌어다 놓으면 바로 반영됩니다.';
    });

    // GitHub Contents API 직접 커밋
    document.getElementById('publishGithubBtn').addEventListener('click', function () {
      var owner = ghOwnerEl.value.trim();
      var repo = ghRepoEl.value.trim();
      var token = ghTokenEl.value.trim();
      if (!owner || !repo || !token) {
        ghStatusEl.className = 'diag-result err';
        ghStatusEl.textContent = '❌ GitHub 아이디, 저장소 이름, Personal Access Token을 모두 입력해 주세요.';
        return;
      }
      saveGithubPrefs();

      var apiUrl = 'https://api.github.com/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/contents/surveys.json';
      var headers = {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json'
      };

      ghStatusEl.className = 'diag-result';
      ghStatusEl.textContent = '⏳ GitHub 저장소의 surveys.json을 업데이트하는 중입니다...';

      fetch(apiUrl, { method: 'GET', headers: headers })
        .then(function (r) {
          if (r.status === 404) return null;
          if (!r.ok) {
            return r.json().then(function (e) {
              throw new Error((e && e.message) || ('HTTP ' + r.status));
            });
          }
          return r.json();
        })
        .then(function (existing) {
          var contentStr = JSON.stringify({ surveys: surveysList }, null, 2) + '\n';
          var body = {
            message: 'Update surveys.json from Hwaseong admin tool (' + surveysList.length + ' surveys)',
            content: utf8ToBase64(contentStr)
          };
          if (existing && existing.sha) {
            body.sha = existing.sha;
          }
          return fetch(apiUrl, {
            method: 'PUT',
            headers: headers,
            body: JSON.stringify(body)
          });
        })
        .then(function (r) {
          return r.json().then(function (data) {
            if (!r.ok) {
              throw new Error((data && data.message) || ('HTTP ' + r.status));
            }
            return data;
          });
        })
        .then(function () {
          ghStatusEl.className = 'diag-result ok';
          ghStatusEl.innerHTML =
            '🚀 <strong>GitHub 반영 완료!</strong> (총 ' + surveysList.length + '개 추가 설문 저장됨)<br>' +
            '약 1~2분 뒤 메인 페이지와 QR 포스터 생성기에 자동 반영됩니다.';
        })
        .catch(function (err) {
          ghStatusEl.className = 'diag-result err';
          ghStatusEl.innerHTML =
            '❌ GitHub 저장 실패: ' + esc(err.message) + '<br>' +
            '• 토큰 권한에 해당 저장소의 <strong>Contents: Read and write</strong>가 켜져 있는지 확인해 주세요.<br>' +
            '• 토큰 설정이 번거로우면 옆의 <strong>[💾 surveys.json 파일 다운로드]</strong>로 수동 업로드하실 수 있습니다.';
        });
    });

    // GitHub에서 최신 surveys.json 불러오기 (로컬 file://에서도 편집 가능)
    document.getElementById('syncFromGithubBtn').addEventListener('click', function () {
      var owner = ghOwnerEl.value.trim();
      var repo = ghRepoEl.value.trim();
      var token = ghTokenEl.value.trim();
      if (!owner || !repo) {
        ghStatusEl.className = 'diag-result err';
        ghStatusEl.textContent = '❌ GitHub 아이디와 저장소 이름을 입력해 주세요.';
        return;
      }
      var headers = { Accept: 'application/vnd.github+json' };
      if (token) headers.Authorization = 'Bearer ' + token;

      ghStatusEl.className = 'diag-result';
      ghStatusEl.textContent = '⏳ GitHub에서 현재 surveys.json을 불러오는 중...';

      fetch('https://api.github.com/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/contents/surveys.json', { headers: headers })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then(function (data) {
          var parsed = JSON.parse(base64ToUtf8(data.content || ''));
          surveysList = Array.isArray(parsed && parsed.surveys) ? parsed.surveys : [];
          renderSavedList();
          onSurveysChanged(surveysList);
          ghStatusEl.className = 'diag-result ok';
          ghStatusEl.textContent = '✅ GitHub에서 현재 등록된 설문 ' + surveysList.length + '건을 불러왔습니다.';
        })
        .catch(function (err) {
          ghStatusEl.className = 'diag-result err';
          ghStatusEl.textContent = '❌ 불러오기 실패 (' + err.message + ') - 아직 surveys.json이 GitHub에 없거나 저장소 이름이 다릅니다.';
        });
    });

    initGithubFields();
    renderDraftQuestions();
    loadExistingSurveys();
  };
})();
