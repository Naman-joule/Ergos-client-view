# Ask Ergos service. Built and run with nl_service/docker-compose.yml (see the README there).
# Settings come from nl_service/.env at run time (env_file); nothing secret is baked into the image.
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt /app/nl_service/requirements.txt
RUN pip install --no-cache-dir -r /app/nl_service/requirements.txt
# the package is imported as nl_service, so it lives at /app/nl_service (.dockerignore keeps out .env, .venv, tests)
COPY . /app/nl_service/
RUN useradd --system --uid 10002 --no-create-home ecvnl
USER 10002
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8090/healthz', timeout=4)"
# 0.0.0.0 inside the container; compose publishes it on the host's 127.0.0.1 only
CMD ["python", "-m", "nl_service", "--host", "0.0.0.0", "--port", "8090"]
