import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Languages } from "lucide-react";

export function LanguageSwitcher() {
  const { i18n } = useTranslation();
  const currentLang = i18n.resolvedLanguage ?? i18n.language ?? "";
  const isGerman = currentLang.toLowerCase().startsWith("de");

  const toggleLanguage = () => {
    const newLang = isGerman ? "en" : "de";
    void i18n.changeLanguage(newLang);
  };

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={toggleLanguage}
      className="gap-2"
    >
      <Languages className="h-4 w-4" />
      {isGerman ? "EN" : "DE"}
    </Button>
  );
}
