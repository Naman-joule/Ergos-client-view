FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY sync.py tables.py ctu_losses.py bill_reader.py upsldc_energy_account.py iex_dor.py oa_alert_mail.py ./
RUN useradd --system --uid 10001 --no-create-home ecvsync
USER 10001
ENTRYPOINT ["python", "sync.py"]
CMD ["--tier", "fast"]
