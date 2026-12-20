# Job refresh worker for the DigitalOcean server (see worker/deploy/README.md).
FROM python:3.13-slim
ENV PYTHONIOENCODING=utf-8 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY . .
RUN chmod +x deploy/refresh.sh
CMD ["deploy/refresh.sh"]
