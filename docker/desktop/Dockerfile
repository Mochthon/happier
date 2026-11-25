FROM ubuntu:22.04

COPY happier.deb /tmp/happier.deb
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        /tmp/happier.deb ca-certificates dbus fonts-dejavu-core libgl1-mesa-dri xauth \
    && rm -rf /var/lib/apt/lists/* /tmp/happier.deb \
    && useradd --create-home --uid 1000 happier \
    && set -- /usr/bin/happier-desktop /usr/bin/happier-desktop-preview /usr/bin/happier-desktop-dev \
    && for executable do \
        if [ -x "$executable" ]; then ln -s "$executable" /usr/local/bin/happier-desktop; fi; \
    done \
    && test -x /usr/local/bin/happier-desktop

COPY entrypoint.sh /usr/local/bin/happier-desktop-entrypoint
RUN chmod 0644 /usr/local/bin/happier-desktop-entrypoint
ENV HOME=/home/happier GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1
USER happier
WORKDIR /home/happier
ENTRYPOINT ["/bin/sh", "/usr/local/bin/happier-desktop-entrypoint"]
