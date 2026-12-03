import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import PageContainer from '../Layout/PageContainer';
import ActionGroup from '../common/ActionGroup';
import Button from '../common/Button';
import { Input } from '../common/FormControl';
import Section from '../common/Section';
import Spinner from '../common/Spinner';
import SapStatus from '../common/SapStatus';
import { useAccountLogin } from '../../hooks/useAccountLogin';
import { usePrivacy } from '../../hooks/usePrivacy';
import { useAccounts } from '../../hooks/useAccounts';
import { useToastStore } from '../../store/toast';
import { getErrorMessage } from '../../utils/error';
import { generateDeviceId } from '../../apple/config';

export default function AddAccountForm() {
  const navigate = useNavigate();
  const { privacyMode } = usePrivacy();
  const { addAccount } = useAccounts();
  const { t } = useTranslation();
  const addToast = useToastStore((s) => s.addToast);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [deviceId, setDeviceId] = useState(() => generateDeviceId());
  const { login, needsCode, resetChallenge, retry } = useAccountLogin();
  const [loading, setLoading] = useState(false);


  function resetVerification() {
    resetChallenge();
    setCode('');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!needsCode) setCode('');
    setLoading(true);

    try {
      const cleanedDeviceId = deviceId.replace(/[: ]/g, "");
      setDeviceId(cleanedDeviceId);

      const account = await login(email, password, cleanedDeviceId, undefined, needsCode ? code : undefined);
      await addAccount(account);
      addToast(t("accounts.addForm.addSuccess"), "success");
      navigate("/accounts");
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      addToast(getErrorMessage(err, t('accounts.addForm.authFailed')), 'error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <PageContainer back={{ to: "/accounts", label: t('nav.backTo', { page: t('nav.accounts') }) }} title={t("accounts.addForm.title")}>
      <div className="max-w-2xl">
        <form onSubmit={handleSubmit} className="space-y-4">
          <Section className="space-y-5">
            <div>
              <label
                htmlFor="email"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                {t("accounts.addForm.email")}
              </label>
              <Input
                id="email"
                type={privacyMode ? "password" : "text"}
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  resetVerification();
                }}
                disabled={loading}
                placeholder={privacyMode ? undefined : t("accounts.addForm.emailPlaceholder")}
                autoComplete={privacyMode ? "off" : "username"}

              />
            </div>

            <div>
              <label
                htmlFor="password"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                {t("accounts.addForm.password")}
              </label>
              <Input
                id="password"
                type="password"
                required
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  resetVerification();
                }}
                disabled={loading}

              />
            </div>

            <div>
              <label
                htmlFor="deviceId"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                {t("accounts.addForm.deviceId")}
              </label>
              <div className="flex items-start gap-2">
                <Input
                  id="deviceId"
                  type={privacyMode ? "password" : "text"}
                  required
                  value={deviceId}
                  onChange={(e) => setDeviceId(e.target.value)}
                  disabled={loading || needsCode}
                  className="flex-1 font-mono"
                />
                <Button
                  type="button"
                  onClick={() => setDeviceId(generateDeviceId())}
                  disabled={loading || needsCode}
                  variant="secondary" className="shrink-0"
                >
                  {t("accounts.addForm.randomize")}
                </Button>
              </div>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {t("accounts.addForm.deviceIdHelp")}
              </p>
            </div>

            {needsCode && (
              <div>
                <label
                  htmlFor="code"
                  className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                >
                  {t("accounts.addForm.code")}
                </label>
                <Input
                  id="code"
                  type={privacyMode ? "password" : "text"}
                  inputMode="numeric"
                  required
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  disabled={loading}
                  placeholder={t("accounts.addForm.codePlaceholder")}

                  autoFocus
                />
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  {t("accounts.addForm.codeHelp")}
                </p>
              </div>
            )}
          </Section>

          <ActionGroup>
            <Button
              type="button"
              onClick={() => navigate("/accounts")}
              disabled={loading}
              variant="secondary"
            >
              {t("accounts.addForm.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={loading || (needsCode && !/^\d{6}$/.test(code))}
              variant="primary"
            >
              {loading && <Spinner />}
              {needsCode
                ? t("accounts.addForm.verify")
                : t("accounts.addForm.signIn")}
            </Button>
          </ActionGroup>
          {retry && <p role="status" className="text-sm">{t('errors.auth.retrying', retry)}</p>}
          <SapStatus />
        </form>
      </div>
    </PageContainer>
  );
}
