// The smallest Google Maps the route map needs: markers are buttons and balloons keep the page's own HTML.
// It runs inside the page, in place of the script the loader requests.
function installFakeMaps() {
  const maps = window.google.maps;
  class Emitter {
    addListener(name, handler) { (this.handlers ??= {})[name] = handler; return { remove() {} }; }
    emit(name) { this.handlers?.[name]?.(); }
  }
  class FakeMap extends Emitter {
    constructor(element) { super(); this.element = element; }
    setCenter() {} setZoom() {} fitBounds() {} getCenter() { return null; } getZoom() { return 12; }
  }
  class InfoWindow extends Emitter {
    constructor({ content }) { super(); this.content = content; }
    setContent(content) { this.content = content; }
    open({ map }) {
      this.close();
      this.element = document.createElement('div');
      this.element.innerHTML = this.content;
      map.element.prepend(this.element);
      this.emit('domready');
    }
    close() { this.element?.remove(); }
  }
  class AdvancedMarkerElement extends Emitter {
    constructor({ map, title }) {
      super();
      this.element = document.createElement('button');
      this.element.textContent = 'Marcador ' + title;
      this.element.onclick = () => this.emit('click');
      map.element.append(this.element);
    }
    set map(value) { if (!value) this.element.remove(); }
  }
  class PinElement { element = document.createElement('span'); }
  class LatLngBounds { extend() {} isEmpty() { return true; } }
  class Polyline { setMap() {} }
  Object.assign(maps, {
    Map: FakeMap, InfoWindow, LatLngBounds, Polyline,
    marker: { AdvancedMarkerElement, PinElement }, geometry: { encoding: { decodePath: () => [] } },
    event: { addListener: (target, name, handler) => target.addListener(name, handler) },
    importLibrary: async () => maps,
  });
  maps.__ib__();
}

export const fakeGoogleMaps = `(${installFakeMaps})()`;
