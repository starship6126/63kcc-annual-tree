'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { Participant } from '../lib/types';
import { api, ApiError } from './api';
import { Modal } from './ui';

const fieldLabels = { nickname: '닉네임', realName: '실명', password: '비밀번호' };
type Field = keyof typeof fieldLabels | 'delete';

export default function ProfileModal({ me, drawStarted, onSaved, onDeleted, onClose, onRefresh }: {
  me: Participant; drawStarted: boolean; onSaved: (me: Participant) => void; onDeleted: (id: string) => void; onClose: () => void; onRefresh: () => void;
}) {
  const [field, setField] = useState<Field>('nickname');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef(false);
  const locked = field === 'realName' && drawStarted;
  const realNameHelp = locked
    ? '공식 추첨이 시작되어 실명을 변경할 수 없어요.'
    : '비밀편지 수신자 검색, 공식 추첨, 실명 표시를 켠 장식에 반영돼요. 공식 추첨 시작 전까지 수정할 수 있어요.';

  function select(next: Field) {
    if (pending.current || next === field) return;
    setField(next); setError(''); setNotice('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || locked) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setError(''); setNotice('');
    if (field === 'password' && fields.get('password') !== fields.get('passwordConfirm')) {
      setError('새 비밀번호가 서로 달라요. 다시 확인해주세요.');
      return;
    }
    pending.current = true; setBusy(true);
    try {
      if (field === 'delete') {
        await api('/api/auth/account', { method: 'DELETE', body: JSON.stringify({ currentPassword: fields.get('currentPassword') }) });
        onDeleted(me.id);
        return;
      }
      const payload = field !== 'password' ? { [field]: fields.get(field) } : {
        currentPassword: fields.get('currentPassword'), password: fields.get('password'), passwordConfirm: fields.get('passwordConfirm'),
      };
      const endpoint = field === 'realName' ? 'real-name' : field;
      const { me: updated } = await api<{ me: Participant }>(`/api/auth/${endpoint}`, { method: 'PATCH', body: JSON.stringify(payload) });
      form.reset();
      onSaved(updated);
      setNotice(field === 'password' ? '비밀번호를 변경했어요.' : `${fieldLabels[field]}을 저장했어요.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '저장하지 못했어요. 다시 시도해주세요.');
      if (err instanceof ApiError && (err.status === 401 || err.status === 410 || (field === 'realName' && err.status === 409))) onRefresh();
    } finally {
      pending.current = false; setBusy(false);
    }
  }

  if (field === 'delete') return <Modal key="delete" title="계정을 삭제할까요?" onClose={() => select('nickname')} dismissible={!busy}>
    <p className="modal-intro"><strong>{me.nickname}</strong> 계정과 내가 쓴 편지, 받은 비밀편지, 트리 장식이 영구 삭제돼요. 완료된 추첨에 표시된 내 이름은 ‘탈퇴한 참가자’로 바뀌어요.</p>
    <form className="form-stack home-auth-form" onSubmit={save} aria-busy={busy}>
      <input type="text" name="username" autoComplete="username" value={me.nickname} readOnly hidden />
      <label className="field"><span>현재 비밀번호</span><input autoFocus type="password" name="currentPassword" autoComplete="current-password" required maxLength={1024} readOnly={busy} /></label>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      <div className="profile-delete-actions"><button type="button" className="btn btn-subtle" disabled={busy} onClick={() => select('nickname')}>취소</button>
        <button className="btn btn-danger" disabled={busy}>{busy ? '삭제 중…' : '계정 영구 삭제'}</button></div>
    </form>
  </Modal>;

  return <Modal key="profile" title="내 정보" onClose={onClose} dismissible={!busy}>
    <dl className="profile-summary">
      <dt>애뉴얼 파티 참가 여부</dt><dd>{me.attendsParty ? '참가' : '미참가'}</dd>
    </dl>
    <div className="recipient-toggle" role="group" aria-label="변경할 정보">
      {(['nickname', 'realName', 'password'] as const).map(option =>
        <button key={option} type="button" className={field === option ? 'selected' : ''} aria-pressed={field === option} disabled={busy} onClick={() => select(option)}>{fieldLabels[option]}</button>
      )}
    </div>
    <form key={field} className="form-stack home-auth-form profile-form" onSubmit={save} aria-busy={busy}>
      {field !== 'password' ? <>
        <label className="field">
          <span>{fieldLabels[field]}</span>
          <input key={me[field]} name={field} defaultValue={me[field]} autoComplete={field === 'nickname' ? 'username' : 'name'}
            autoCapitalize="none" spellCheck={false} required minLength={2} maxLength={field === 'nickname' ? 20 : 30}
            readOnly={busy || locked} aria-describedby="profile-name-help" />
        </label>
        <p className="small-text muted" id="profile-name-help">
          {field === 'nickname' ? '변경한 닉네임으로 로그인해요. 이미 걸어둔 장식에도 새 닉네임이 표시돼요.' : realNameHelp}
        </p>
      </> : <>
        <input type="text" name="username" autoComplete="username" value={me.nickname} readOnly hidden />
        <label className="field"><span>현재 비밀번호</span><input type="password" name="currentPassword" autoComplete="current-password" required maxLength={1024} readOnly={busy} /></label>
        <label className="field"><span>새 비밀번호</span><input type="password" name="password" autoComplete="new-password" required maxLength={1024} readOnly={busy} /></label>
        <label className="field"><span>새 비밀번호 확인</span><input type="password" name="passwordConfirm" autoComplete="new-password" required maxLength={1024} readOnly={busy} /></label>
      </>}
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      {notice ? <p className="profile-saved" role="status">{notice}</p> : null}
      {!locked ? <button className="btn btn-primary" disabled={busy}>{busy ? '저장 중…' : `${fieldLabels[field]} 저장`}</button> : null}
    </form>
    <button type="button" className="home-auth-switch" disabled={busy} onClick={() => select('delete')}>계정 삭제</button>
  </Modal>;
}
