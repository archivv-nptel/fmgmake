import { useTranslation } from "react-i18next";
import { FB_PART } from "@formbricks/survey-ui/parts";

export function FormbricksBranding() {
  const { t } = useTranslation();
  return (
    <span className="flex justify-center">
      <a
        data-fb-part={FB_PART.branding}
        href="https://github.com/archivv-nptel/fmgmake"
        target="_blank"
        rel="noopener noreferrer">
        <p className="text-signature text-xs">
          {t("common.powered_by")}{" "}
          <b>
            <span className="text-branding-text hover:text-signature">FmgMake</span>
          </b>
        </p>
      </a>
    </span>
  );
}
