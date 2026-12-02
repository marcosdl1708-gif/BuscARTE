(() => {
  'use strict';
  const entry = document.querySelector('[data-search-source]');
  const section = document.getElementById('busquedas');
  if (!entry && !section) return;
  const url = '/.netlify/functions/busquedas-guardadas';
  const disciplines = {musica:'Música',actuacion:'Actuación',audiovisual:'Audiovisual',modelaje:'Modelaje',diseno:'Diseño',tatuaje:'Tatuaje',danza:'Danza',maquillaje:'Maquillaje',circo:'Circo',escritura:'Escritura'};
  const adTypes = {'':'Todas las oportunidades',busco:'Busco artista',ofrezco:'Me ofrezco',jam:'Eventos',clases:'Clases'};
  const session = window.BuscARTESesion;
  const user = () => session?.status === 'verified' ? String(session.user.id) : '';
  let actor = '', sequence = 0, filter = '', dialog = null, ready = false;
  const make = (tag, value) => { const el = document.createElement(tag); if (value !== undefined) el.textContent = value; return el; };
  function link(href, text) { const a=make('a', text); a.href=href; return a; }
  function button(text) { const b=make('button', text); b.type='button'; b.className='saved-search-button'; return b; }
  async function api(params='', body=null) {
    const options = {credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Buscarte-Actor':actor}};
    if (body) {options.method='POST';options.headers['Content-Type']='application/json';options.body=JSON.stringify(body);}
    const response = await fetch(url+params,options);
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'No pudimos actualizar tus búsquedas.');
    return result;
  }
  function summary(s) {
    return [s.kind==='perfiles'?'Artistas':adTypes[s.adType]||'Anuncios', disciplines[s.discipline], s.role, s.zone || 'Todo el país'].filter(Boolean).join(' · ');
  }
  function optionSelect(items, selected) {
    const el = make('select');
    for (const [value,label] of Object.entries(items)) el.add(new Option(label,value));
    if (Object.hasOwn(items,selected)) el.value=selected;
    return el;
  }
  function labelControl(form, label, control) {
    const el=make('label',label);
    el.append(control); form.append(el);
  }
  function sourceCriteria(kind) {
    const result={discipline:'musica',adType:'',role:'',zone:''};
    if(kind==='perfiles') {
      if(typeof rubroActivo==='string') result.discipline=rubroActivo;
      result.role=document.querySelector('#filters-rubro-principal .filter-group:first-child .fchip.on')?.textContent.trim() || '';
      const city=document.getElementById('ciudad-select')?.value;
      result.zone=document.getElementById('barrio-input')?.value.trim() || (city && city!=='Todo el país'?city:'');
    } else {
      const board=typeof getRubroFiltroEfectivo==='function' && getRubroFiltroEfectivo();
      if(Object.hasOwn(disciplines,board)) result.discipline=board;
      if(typeof tipoFiltro==='string' && Object.hasOwn(adTypes,tipoFiltro)) result.adType=tipoFiltro;
      const panel=document.querySelector('.filter-panel.active');
      result.zone=panel?.querySelector('input[placeholder*="zona" i],input[placeholder*="barrio" i],input[id*="zona"]')?.value.trim() || '';
      const first=panel?.querySelector('.fchip.on')?.textContent.trim();
      if(typeof INSTRUMENTOS!=='undefined' && INSTRUMENTOS.includes(first)) result.role=first;
    }
    return result;
  }

  function openEditor() {
    if (!ready || !actor || actor!==user() || dialog?.open) return;
    const owner=actor, kind=entry.dataset.searchSource, defaults=sourceCriteria(kind);
    const modal=make('dialog');dialog=modal;modal.className='saved-search-dialog';modal.setAttribute('aria-labelledby','save-search-heading');
    const form=make('form'), heading=make('h2','Guardar búsqueda');
    heading.id='save-search-heading';
    form.append(heading,make('p',kind==='perfiles'?'Elegí los criterios para encontrar perfiles publicados desde hoy.':'Elegí los criterios para encontrar anuncios publicados desde hoy.'));
    const discipline=optionSelect(disciplines,defaults.discipline);
    const type=optionSelect(adTypes,defaults.adType);
    labelControl(form,'Rubro',discipline);
    if(kind==='anuncios') labelControl(form,'Tipo de anuncio',type);
    const role=make('input');role.maxLength=80;role.value=defaults.role;role.placeholder='Ej. Bajo';
    labelControl(form,'Instrumento o rol exacto (opcional)',role);
    const zone=make('input');zone.maxLength=100;zone.value=defaults.zone;zone.placeholder='Ej. Rosario';
    labelControl(form,'Ciudad o barrio exacto (opcional)',zone);
    const status=make('p');status.setAttribute('role','status');
    const actions=make('div');actions.className='saved-search-actions';
    const cancel=button('Cancelar'),save=button('Guardar');save.type='submit';
    cancel.onclick=()=>modal.close();
    actions.append(cancel,save);form.append(actions,status);modal.append(form);document.body.append(modal);
    modal.addEventListener('close',()=>{modal.remove();if(dialog===modal)dialog=null;});
    form.onsubmit=async e=>{
      e.preventDefault();
      if(owner!==user() || owner!==actor || save.disabled) return;
      save.disabled=true;status.textContent='Guardando…';
      try {
        await api('',{action:'save',kind,discipline:discipline.value,adType:kind==='anuncios'?type.value:'',role:role.value.trim(),zone:zone.value.trim()});
        if(owner!==user() || owner!==actor || !modal.open) return;
        modal.close();entry.querySelector('[role=status]').replaceChildren(document.createTextNode('Búsqueda guardada. '),link('/buscARTE_guardados.html#busquedas','Ver en Guardados'));
      } catch(error){if(modal.open)status.textContent=error.message;}
      finally{save.disabled=false;}
    };
    modal.showModal();
  }

  function render(data) {
    const list=section.querySelector('[data-saved-list]'), results=section.querySelector('[data-saved-results]');
    list.replaceChildren();results.replaceChildren();
    if(!data.searches.length) {
      list.append(make('p','Guardá una búsqueda desde el directorio de artistas o el tablón de anuncios.'));
      list.append(link('/buscARTE_busqueda.html','Buscar artistas'),document.createTextNode(' · '),link('/buscARTE_anuncios.html','Ver anuncios'));
      return;
    }
    const ul=make('ul');
    for(const s of data.searches) {
      const li=make('li');li.append(make('span',summary(s)));
      const remove=button('Quitar');remove.setAttribute('aria-label','Quitar búsqueda: '+summary(s));
      remove.onclick=async ()=>{
        const owner=actor;if(!owner || owner!==user())return;
        remove.disabled=true;
        try {
          await api('',{action:'remove',id:String(s.id)});
          if(owner!==user() || owner!==actor)return;
          if(filter===String(s.id))filter='';
          await load(true);
        } catch(error){if(owner===user())section.querySelector('[data-saved-status]').textContent=error.message;}
        finally{remove.disabled=false;}
      };
      li.append(remove);ul.append(li);
    }
    list.append(ul);
    const title=make('h3','Coincidencias nuevas'); results.append(title);
    if(data.searches.length>1) {
      const choices={'':'Todas mis búsquedas'};
      for(const s of data.searches)choices[s.id]=summary(s);
      const select=optionSelect(choices,filter);select.value=filter;
      labelControl(results,'Mostrar',select);
      select.onchange=()=>{filter=select.value;load(true);};
    }
    if(!data.matches.length) {results.append(make('p','Todavía no hay coincidencias nuevas.'));return;}
    if(data.hasMore)results.append(make('p','Se muestran las 50 coincidencias más recientes.'));
    const rows=make('ul');
    for(const item of data.matches) {
      if(!['perfiles','anuncios'].includes(item.kind)|| !/^[1-9]\d*$/.test(String(item.id)))continue;
      const path=item.kind==='perfiles'?'buscARTE_perfil_publico':'buscARTE_anuncio_detalle';
      const li=make('li');
      li.append(link('/'+path+'.html?id='+encodeURIComponent(item.id),item.title || (item.kind==='perfiles'?'Ver artista':'Ver anuncio')));
      if(item.zone)li.append(make('span',item.zone));
      rows.append(li);
    }
    results.append(rows);
  }

  async function load(force=false) {
    const next=user();
    if(!force && actor===next)return;
    if(next!==actor) {
      dialog?.close();ready=false;filter='';
      if(entry){entry.hidden=true;entry.querySelector('[role=status]').replaceChildren();}
      if(section){section.hidden=true;for(const el of section.querySelectorAll('[data-saved-list],[data-saved-results],[data-saved-status]'))el.replaceChildren();}
    }
    actor=next;const seq=++sequence;
    if(!next)return;
    try {
      const data=await api(section ? (filter?'?search='+encodeURIComponent(filter):'') : '?availability=1');
      if(seq!==sequence || user()!==next)return;
      ready=data.enabled===true;
      if(entry)entry.hidden=!ready;
      if(section) {
        const first=section.hidden;
        section.hidden=!ready;
        if(ready){render(data);section.querySelector('[data-saved-status]').textContent='';window.BuscARTEAvisos?.refresh?.();
          if(first && location.hash==='#busquedas')section.scrollIntoView({block:'start'});}
      }
    } catch {
      if(seq!==sequence || next!==user())return;
      if(section && (ready || location.hash==='#busquedas')) {
        section.hidden=false;
        const retry=button('Reintentar');retry.onclick=()=>load(true);
        section.querySelector('[data-saved-status]').replaceChildren(document.createTextNode('No pudimos cargar las búsquedas. '),retry);
      }
    }
  }
  entry?.querySelector('button')?.addEventListener('click',openEditor);
  window.addEventListener('buscarte:sessionchange',()=>load());
  session?.ready.then(()=>load());
})();
