/**
 * 화성센터 관리자 도구 - 설문 추가 · 삭제 · GitHub 바로 반영 모듈
 * - 글 입력(한 줄/긴 의견), 가로 배치 객관식(단일/중복선택), 0~10 슬라이더, 5점 척도, 숫자, 날짜 지원
 * - 기본 설문 3종 숨김(삭제)/복원 및 추가 설문 수정/삭제 → GitHub Contents API로 즉시 반영
 */
(function () {
  'use strict';

  var BUILTIN_SURVEYS = [
    { key: 'taxi', title: '개인택시 양수교육 설문', badge: '택시 양수 (기본)' },
    { key: 'bus', title: '버스양성과정 설문', badge: '버스 양성 (기본)' },
    { key: 'general', title: '일반과정 설문', badge: '일반·법정 (기본)' }
  ];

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

  window.initHwaseongSurveyBuilder = function (hooks) {
    var onSurveysChanged = (hooks && hooks.onSurveysChanged) || function () {};
    var surveysList = [];
    var hiddenBuiltins = [];
    var editingId = null;
    var draftQuestions = [];

    var titleInput = document.getElementById('builderTitle');
    var badgeInput = document.getElementById('builderBadge');
    var descInput = document.getElementById('builderDesc');
    var qListEl = document.getElementById('builderQuestionsList');
    var builtinListEl = document.getElementById('builtinSurveysList');
    var savedListEl = document.getElementById('savedSurveysList');

    var ghOwnerEl = document.getElementById('ghOwner');
    var ghRepoEl = document.getElementById('ghRepo');
    var ghTokenEl = document.getElementById('ghToken');
    var ghRememberEl = document.getElementById('ghRemember');
    var ghStatusEl = document.getElementById('ghPublishStatus');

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

    function loadExistingSurveys() {
      if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
        renderBuiltinList();
        renderSavedList();
        return;
      }
      fetch('./surveys.json?v=' + Date.now())
        .then(function (r) { return r.ok ? r.json() : { hiddenBuiltins: [], surveys: [] }; })
        .then(function (data) {
          hiddenBuiltins = Array.isArray(data && data.hiddenBuiltins) ? data.hiddenBuiltins : [];
          surveysList = Array.isArray(data && data.surveys) ? data.surveys : [];
          renderBuiltinList();
          renderSavedList();
          onSurveysChanged(surveysList);
        })
        .catch(function () {
          renderBuiltinList();
          renderSavedList();
        });
    }

    function renderDraftQuestions() {
      if (draftQuestions.length === 0) {
        qListEl.innerHTML =
          '<div class="builder-empty">아직 문항이 없습니다. 아래 <strong>+ 문항 추가</strong> 버튼을 눌러 원하는 유형(글 입력, 가로 객관식, 중복 선택, 슬라이더 등)으로 만들어 주세요.</div>';
        return;
      }

      qListEl.innerHTML = draftQuestions
        .map(function (q, i) {
          var needsOpts = q.type === 'radio' || q.type === 'checkbox';
          var isSection = q.type === 'section';
          var optsStr = (q.options || []).join(', ');
          return (
            '<div class="builder-q-item" data-qidx="' + i + '">' +
              '<div class="builder-q-head">' +
                '<span class="builder-q-num">' + (isSection ? '안내 문구 ' : '문항 ') + (i + 1) + '</span>' +
                '<div class="builder-q-btns">' +
                  '<button type="button" class="mini-btn" data-act="up" data-qidx="' + i + '">↑</button>' +
                  '<button type="button" class="mini-btn" data-act="down" data-qidx="' + i + '">↓</button>' +
                  '<button type="button" class="mini-btn danger" data-act="del" data-qidx="' + i + '">삭제</button>' +
                '</div>' +
              '</div>' +
              '<input type="text" class="bq-label" data-qidx="' + i + '" value="' + esc(q.label) + '" placeholder="설문 문항 내용을 입력하세요 (예: 차량 급발진 사고의 원인)">' +
              '<div class="builder-q-row">' +
                '<select class="bq-type" data-qidx="' + i + '">' +
                  '<option value="text"' + (q.type === 'text' ? ' selected' : '') + '>글 입력 (짧은 한 줄)</option>' +
                  '<option value="textarea"' + (q.type === 'textarea' ? ' selected' : '') + '>글 입력 (긴 의견 · 서술형)</option>' +
                  '<option value="radio"' + (q.type === 'radio' ? ' selected' : '') + '>객관식 (단일 선택 · 가로 배치)</option>' +
                  '<option value="checkbox"' + (q.type === 'checkbox' ? ' selected' : '') + '>객관식 (중복 선택 가능 · 가로 배치)</option>' +
                  '<option value="slider10"' + (q.type === 'slider10' ? ' selected' : '') + '>0~10점 슬라이더</option>' +
                  '<option value="scale5"' + (q.type === 'scale5' ? ' selected' : '') + '>5점 척도 (매우불만족~매우만족)</option>' +
                  '<option value="number"' + (q.type === 'number' ? ' selected' : '') + '>숫자 입력</option>' +
                  '<option value="date"' + (q.type === 'date' ? ' selected' : '') + '>날짜 선택</option>' +
                  '<option value="section"' + (q.type === 'section' ? ' selected' : '') + '>안내 문구 / 소제목 (입력칸 없음)</option>' +
                '</select>' +
                (isSection
                  ? ''
                  : '<label class="bq-req-label"><input type="checkbox" class="bq-req" data-qidx="' + i + '"' + (q.required !== false ? ' checked' : '') + '> 필수</label>') +
              '</div>' +
              (isSection
                ? ''
                : '<div style="margin-top:8px;"><input type="text" class="bq-short" data-qidx="' + i + '" value="' + esc(q.shortLabel || '') + '" placeholder="구글 시트 요약 열 이름 (비워두면 자동 요약됨, 예: 급발진 원인)"></div>') +
              '<div class="bq-opts-wrap" style="display:' + (needsOpts ? 'block' : 'none') + ';margin-top:8px;">' +
                '<input type="text" class="bq-opts" data-qidx="' + i + '" value="' + esc(optsStr) + '" placeholder="보기를 쉼표(,)로 구분해 입력 (예: 남자, 여자 또는 차량결함, 운전자 실수)">' +
              '</div>' +
            '</div>'
          );
        })
        .join('');
    }

    function renderBuiltinList() {
      if (!builtinListEl) return;
      builtinListEl.innerHTML = BUILTIN_SURVEYS.map(function (b) {
        var isHidden = hiddenBuiltins.indexOf(b.key) > -1;
        return (
          '<div class="saved-sv-row" style="' + (isHidden ? 'opacity:0.65;background:#fff5f5;border-color:#fecaca;' : '') + '">' +
            '<div class="saved-sv-info">' +
              '<strong>' + esc(b.title) + (isHidden ? ' <span style="color:#d64545;font-size:12px;">(메인에서 숨김됨)</span>' : '') + '</strong>' +
              '<span>' + esc(b.badge) + '</span>' +
            '</div>' +
            '<div class="builder-q-btns">' +
              (isHidden
                ? '<button type="button" class="mini-btn" data-bact="show" data-bkey="' + b.key + '">다시 표시</button>'
                : '<button type="button" class="mini-btn danger" data-bact="hide" data-bkey="' + b.key + '">메인에서 삭제(숨김)</button>') +
            '</div>' +
          '</div>'
        );
      }).join('');
    }

    function renderSavedList() {
      if (surveysList.length === 0) {
        savedListEl.innerHTML =
          '<div class="builder-empty">등록된 추가 설문이 없습니다. 위에서 새 설문을 만들어 추가해 주세요.</div>';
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
          var needsOpts = q.type === 'radio' || q.type === 'checkbox';
          return {
            id: 'q' + (i + 1),
            type: q.type,
            label: q.label.trim(),
            shortLabel: (q.shortLabel || '').trim(),
            required: q.type === 'section' ? false : q.required !== false,
            options: needsOpts ? (q.options || []) : []
          };
        })
      };
    }

    function publishToGithub(commitMsg) {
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
          var payloadObj = {
            hiddenBuiltins: hiddenBuiltins,
            surveys: surveysList
          };
          var contentStr = JSON.stringify(payloadObj, null, 2) + '\n';
          var body = {
            message: commitMsg || ('Update surveys.json (' + surveysList.length + ' custom surveys)'),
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
            '🚀 <strong>GitHub 반영 완료!</strong> (추가 설문 ' + surveysList.length + '개 / 숨김 기본설문 ' + hiddenBuiltins.length + '개)<br>' +
            '약 1~2분 뒤 메인 화면(<code>index.html</code>)과 QR 포스터 생성기에 자동 반영됩니다.';
        })
        .catch(function (err) {
          ghStatusEl.className = 'diag-result err';
          ghStatusEl.innerHTML =
            '❌ GitHub 저장 실패: ' + esc(err.message) + '<br>' +
            '• 토큰 만료 여부 또는 저장소 <strong>Contents: Read and write</strong>(또는 Classic <code>public_repo</code>) 권한을 확인해 주세요.<br>' +
            '• 토큰 없이 반영하려면 옆의 <strong>[💾 surveys.json 다운로드]</strong> 후 GitHub에 업로드하시면 됩니다.';
        });
    }

    // 문항 편집 이벤트
    qListEl.addEventListener('input', function (e) {
      var idx = parseInt(e.target.dataset.qidx, 10);
      if (isNaN(idx) || !draftQuestions[idx]) return;
      if (e.target.classList.contains('bq-label')) {
        draftQuestions[idx].label = e.target.value;
      } else if (e.target.classList.contains('bq-short')) {
        draftQuestions[idx].shortLabel = e.target.value;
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
        type: 'text',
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
        '✅ <strong>' + esc(obj.title) + '</strong> 설문이 목록에 반영되었습니다.<br>' +
        '실제 사이트에 반영하려면 아래 <strong>[🚀 GitHub에 바로 저장 · 배포하기]</strong>를 눌러주세요.';
    });

    // 기본 설문 숨김(삭제) / 다시 표시
    if (builtinListEl) {
      builtinListEl.addEventListener('click', function (e) {
        var bact = e.target.dataset.bact;
        var bkey = e.target.dataset.bkey;
        if (!bact || !bkey) return;

        if (bact === 'hide') {
          if (hiddenBuiltins.indexOf(bkey) === -1) hiddenBuiltins.push(bkey);
        } else if (bact === 'show') {
          hiddenBuiltins = hiddenBuiltins.filter(function (k) { return k !== bkey; });
        }
        renderBuiltinList();

        if (ghOwnerEl.value.trim() && ghRepoEl.value.trim() && ghTokenEl.value.trim()) {
          if (confirm('변경한 기본 설문 표시 상태를 지금 바로 GitHub 사이트에 반영할까요?')) {
            publishToGithub('Toggle built-in survey visibility: ' + bkey);
            return;
          }
        }
        ghStatusEl.className = 'diag-result';
        ghStatusEl.innerHTML =
          'ℹ️ 변경사항이 대기 중입니다. 아래 <strong>[🚀 GitHub에 바로 저장 · 배포하기]</strong>를 누르면 실제 메인 화면에 반영됩니다.';
      });
    }

    // 추가 설문 수정 / 삭제 (토큰 있으면 즉시 GitHub 반영 옵션 제공)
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
        if (!confirm('"' + sv.title + '" 설문을 삭제할까요?')) return;
        surveysList.splice(idx, 1);
        renderSavedList();
        onSurveysChanged(surveysList);

        if (ghOwnerEl.value.trim() && ghRepoEl.value.trim() && ghTokenEl.value.trim()) {
          if (confirm('삭제된 내용을 지금 바로 GitHub 사이트에 반영할까요?')) {
            publishToGithub('Delete survey: ' + sv.title);
            return;
          }
        }
        ghStatusEl.className = 'diag-result';
        ghStatusEl.innerHTML =
          '🗑️ <strong>' + esc(sv.title) + '</strong> 설문이 목록에서 삭제되었습니다.<br>' +
          '아래 <strong>[🚀 GitHub에 바로 저장 · 배포하기]</strong>를 누르면 실제 사이트에서도 사라집니다.';
      }
    });

    document.getElementById('downloadJsonBtn').addEventListener('click', function () {
      var jsonStr = JSON.stringify({ hiddenBuiltins: hiddenBuiltins, surveys: surveysList }, null, 2);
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

    document.getElementById('publishGithubBtn').addEventListener('click', function () {
      publishToGithub();
    });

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
          hiddenBuiltins = Array.isArray(parsed && parsed.hiddenBuiltins) ? parsed.hiddenBuiltins : [];
          surveysList = Array.isArray(parsed && parsed.surveys) ? parsed.surveys : [];
          renderBuiltinList();
          renderSavedList();
          onSurveysChanged(surveysList);
          ghStatusEl.className = 'diag-result ok';
          ghStatusEl.textContent = '✅ GitHub에서 추가 설문 ' + surveysList.length + '건, 숨김 기본설문 ' + hiddenBuiltins.length + '건을 불러왔습니다.';
        })
        .catch(function (err) {
          ghStatusEl.className = 'diag-result err';
          ghStatusEl.textContent = '❌ 불러오기 실패 (' + err.message + ') - 아직 surveys.json이 GitHub에 없거나 저장소 이름이 다릅니다.';
        });
    });

    initGithubFields();
    renderDraftQuestions();
    renderBuiltinList();
    loadExistingSurveys();
  };
})();
