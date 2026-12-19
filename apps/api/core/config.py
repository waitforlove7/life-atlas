from pathlib import Path
from urllib.parse import urlparse

from pydantic_settings import BaseSettings

_API_DIR = Path(__file__).resolve().parents[1]
_REPO_DIR = _API_DIR.parents[1] if len(_API_DIR.parents) >= 2 else _API_DIR
_DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"
_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1"})


class Settings(BaseSettings):
    database_url: str = "postgresql+asyncpg://atlas:atlas@localhost:5432/lifeatlas"
    app_title: str = "Life Atlas API"
    debug: bool = False
    log_level: str = "INFO"
    cors_origins: str = (
        "http://localhost:3000,http://localhost:3001,"
        "http://127.0.0.1:3000,http://127.0.0.1:3001"
    )
    storage_dir: str | None = None
    max_image_bytes: int = 10 * 1024 * 1024
    max_image_pixels: int = 40_000_000
    llm_base_url: str | None = None
    llm_api_key: str | None = None
    llm_model: str = "gpt-4o-mini"
    llm_timeout_seconds: float = 30.0
    llm_max_tool_steps: int = 4

    model_config = {
        "env_file": (str(_API_DIR / ".env"), str(_REPO_DIR / ".env")),
        "env_file_encoding": "utf-8",
        "extra": "ignore",
    }

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def _clean_llm_api_key(self) -> str | None:
        if not self.llm_api_key:
            return None
        stripped = self.llm_api_key.strip()
        return stripped or None

    @property
    def _clean_llm_base_url(self) -> str | None:
        if not self.llm_base_url:
            return None
        stripped = self.llm_base_url.strip()
        return stripped or None

    @property
    def _is_local_ollama_url(self) -> bool:
        url = self._clean_llm_base_url
        if not url:
            return False
        parsed = urlparse(url)
        return parsed.scheme in {"http", "https"} and (parsed.hostname or "").lower() in _LOCAL_HOSTS

    @property
    def llm_configured(self) -> bool:
        return bool(self._clean_llm_api_key or self._is_local_ollama_url)

    @property
    def resolved_llm_base_url(self) -> str | None:
        if self._clean_llm_base_url:
            return self._clean_llm_base_url
        if self._clean_llm_api_key:
            return _DEFAULT_OPENAI_BASE_URL
        return None

    @property
    def llm_provider(self) -> str | None:
        if not self.llm_configured:
            return None
        url = self.resolved_llm_base_url or ""
        host = (urlparse(url).hostname or "").lower()
        if host == "api.openai.com":
            return "openai"
        if host in _LOCAL_HOSTS:
            return "ollama"
        return "openai-compatible"


settings = Settings()
